/**
 * Whether a client version can open data that another version of the same
 * client wrote. Clients migrate their database forward on their own, but a
 * migrated database can't always be read by the version before it, and some
 * releases can't read older data at all and need a fresh sync.
 *
 * KindNode only acts on what it knows:
 * - A version can always open data written by the same version.
 * - A listed boundary means versions on either side can't share data.
 * - Otherwise an upgrade is allowed, as clients migrate forward. Going back
 *   to an older version after a newer one opened the data is only done
 *   automatically when the newer version never ran (see upgradeRecovery).
 */

export type ClientVersion = [major: number, minor: number, patch: number];

type DataBoundary = {
  /** The first version that can't share data with versions before it. */
  version: string;
  reason: string;
};

const BOUNDARIES: Record<string, DataBoundary[]> = {
  // https://github.com/erigontech/erigon/releases/tag/v3.0.0
  // "Upgrade from Erigon2: No. Please re-sync."
  erigon: [
    {
      version: '3.0.0',
      reason:
        'Erigon 3 can’t use data from Erigon 2, and Erigon 2 can’t use data from Erigon 3.',
    },
  ],
};

/** Finds a semantic version such as v1.14.11 in a version string or tag. */
export const parseClientVersion = (
  text: string | undefined,
): ClientVersion | undefined => {
  const match = text?.match(/(?:^|[^\d.])v?(\d{1,4})\.(\d{1,4})\.(\d{1,6})/u);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
};

export const compareVersions = (a: ClientVersion, b: ClientVersion) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export const formatVersion = (version: ClientVersion) =>
  `v${version.join('.')}`;

/** The newer of two version strings, keeping a known version over none. */
export const newerVersion = (a?: string, b?: string) => {
  const left = parseClientVersion(a);
  const right = parseClientVersion(b);
  if (!left) return right ? b : a;
  if (!right) return a;
  return compareVersions(right, left) > 0 ? b : a;
};

export type DataCompatibility = {
  compatible: boolean;
  /** Whether KindNode knows, rather than assumes, the answer. */
  known: boolean;
  reason?: string;
};

/**
 * Can `target` open data last opened by `dataVersion`? `known` is false when
 * either version is unknown or nothing is recorded for this client.
 */
export const checkDataCompatibility = (
  specId: string,
  dataVersion: string | undefined,
  target: string | undefined,
): DataCompatibility => {
  const data = parseClientVersion(dataVersion);
  const next = parseClientVersion(target);
  if (!data || !next) return { compatible: true, known: false };
  const order = compareVersions(next, data);
  if (order === 0) return { compatible: true, known: true };
  const [low, high] = order > 0 ? [data, next] : [next, data];
  for (const boundary of BOUNDARIES[specId.replace(/-beacon$/u, '')] ?? []) {
    const at = parseClientVersion(boundary.version);
    if (at && compareVersions(low, at) < 0 && compareVersions(high, at) >= 0) {
      return {
        compatible: false,
        known: true,
        reason: `${formatVersion(next)} can’t open the data that ${formatVersion(data)} uses. ${boundary.reason}`,
      };
    }
  }
  return { compatible: true, known: false };
};

/** Same client release, so the same data format. */
export const isSameVersion = (a?: string, b?: string) => {
  const left = parseClientVersion(a);
  const right = parseClientVersion(b);
  return !!left && !!right && compareVersions(left, right) === 0;
};
