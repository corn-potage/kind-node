import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { throttle } from 'throttle-debounce';

import logger from './logger';
import { parseFileNameFromUrl } from './util/parseFileNameFromUrl';

export type FileDownloadProgress = {
  totalBytes: number;
  downloadedBytes: number;
};

export type DownloadVerification = {
  /** Expected SHA-256 of the file, hex. */
  sha256?: string;
  /** Expected size in bytes. */
  size?: number;
};

const SHA256_HEX = /^[a-f0-9]{64}$/u;

export const normalizeSha256 = (value: string | undefined | null) => {
  if (!value) return undefined;
  const hex = value
    .replace(/^sha256:/iu, '')
    .trim()
    .toLowerCase();
  if (!SHA256_HEX.test(hex)) throw new Error('Invalid SHA-256 checksum.');
  return hex;
};

export const sha256OfFile = async (filePath: string): Promise<string> => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
};

/**
 * Downloads a file over HTTPS into `directory`.
 *
 * The file is written to a temporary name and only renamed into place once
 * the response succeeded, the size matches and (when given) the SHA-256
 * matches. A file left from an earlier download is reused only if it
 * matches the expected checksum; otherwise it is downloaded again. A failed
 * download leaves nothing behind.
 * @returns path of the downloaded file
 */
export const downloadFile = async (
  downloadUrl: string,
  directory: string,
  progressListener?: (progress: FileDownloadProgress) => void,
  verification: DownloadVerification = {},
): Promise<string> => {
  const url = new URL(downloadUrl);
  if (url.protocol !== 'https:') {
    throw new Error('Downloads must use HTTPS.');
  }
  const expectedSha256 = normalizeSha256(verification.sha256);
  const downloadFileName = path.basename(parseFileNameFromUrl(downloadUrl));
  if (
    !downloadFileName ||
    downloadFileName === '.' ||
    downloadFileName === '..'
  ) {
    throw new Error('The download URL has no file name.');
  }
  const fileOutPath = path.join(directory, downloadFileName);
  logger.info(`downloading file ${url.origin}${url.pathname}`);

  if (expectedSha256) {
    const existing = await sha256OfFile(fileOutPath).catch(
      (): undefined => undefined,
    );
    if (existing === expectedSha256) {
      logger.info('Verified file from an earlier download already exists');
      return fileOutPath;
    }
  }

  const temporaryPath = path.join(
    directory,
    `.${downloadFileName}.${randomUUID()}.partial`,
  );
  try {
    // fetch follows redirects (GitHub release assets redirect to a CDN)
    const response = await fetch(url, {
      headers: { Accept: 'application/octet-stream' },
      redirect: 'follow',
    });
    if (!response.ok || !response.body) {
      throw new Error(`Download failed: HTTP ${response.status}`);
    }
    if (response.url && new URL(response.url).protocol !== 'https:') {
      throw new Error('The download was redirected away from HTTPS.');
    }
    const contentLength = Number.parseInt(
      response.headers.get('content-length') ?? '',
      10,
    );
    const totalBytes = Number.isFinite(contentLength) ? contentLength : 0;

    let downloadedBytes = 0;
    const hash = createHash('sha256');
    const reportProgress = throttle(1000, (currBytes: number) => {
      progressListener?.({ totalBytes, downloadedBytes: currBytes });
    });
    const measure = new Transform({
      transform(chunk, _encoding, callback) {
        downloadedBytes += chunk.length;
        hash.update(chunk);
        reportProgress(downloadedBytes);
        callback(null, chunk);
      },
    });
    const file = await open(temporaryPath, 'wx', 0o600);
    try {
      await pipeline(
        Readable.fromWeb(
          response.body as import('node:stream/web').ReadableStream,
        ),
        measure,
        file.createWriteStream(),
      );
    } finally {
      await file.close().catch(() => {});
    }

    if (totalBytes && downloadedBytes !== totalBytes) {
      throw new Error('The download was incomplete.');
    }
    if (
      verification.size !== undefined &&
      downloadedBytes !== verification.size
    ) {
      throw new Error('The downloaded file has an unexpected size.');
    }
    const actualSha256 = hash.digest('hex');
    if (expectedSha256 && actualSha256 !== expectedSha256) {
      throw new Error('The downloaded file failed its checksum check.');
    }
    logger.info(`downloaded ${downloadFileName} sha256 ${actualSha256}`);

    // Read-only for everyone, then move into place in one step.
    await chmod(temporaryPath, 0o444);
    await rm(fileOutPath, { force: true });
    await rename(temporaryPath, fileOutPath);
    return fileOutPath;
  } catch (err) {
    logger.error('error downloading file', err);
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw err;
  }
};
