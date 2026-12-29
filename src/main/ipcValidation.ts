import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IpcMainInvokeEvent } from 'electron';
import type { ConfigValuesMap } from '../common/nodeConfig';

/**
 * Runtime checks for IPC requests. TypeScript types in the preload bridge
 * are not enforced at runtime, so every handler checks who sent a request
 * and what it contains before acting on it.
 */

export class IpcValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IpcValidationError';
  }
}

let trustedRenderer:
  | { kind: 'devServer'; origin: string }
  | { kind: 'file'; filePath: string }
  | undefined;

/** Records the page the main window loads, so only it can call IPC. */
export const setTrustedRenderer = (entry: {
  devServerUrl?: string;
  indexHtmlPath?: string;
}) => {
  if (entry.devServerUrl) {
    trustedRenderer = {
      kind: 'devServer',
      origin: new URL(entry.devServerUrl).origin,
    };
  } else if (entry.indexHtmlPath) {
    trustedRenderer = {
      kind: 'file',
      filePath: path.resolve(entry.indexHtmlPath),
    };
  }
};

export const isTrustedRendererUrl = (rawUrl: string | undefined): boolean => {
  if (!rawUrl || !trustedRenderer) return false;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (trustedRenderer.kind === 'devServer') {
    return url.origin === trustedRenderer.origin;
  }
  if (url.protocol !== 'file:' || (url.host && url.host !== 'localhost')) {
    return false;
  }
  // Query strings and hashes select screens; the file itself must match.
  url.search = '';
  url.hash = '';
  return path.resolve(fileURLToPath(url)) === trustedRenderer.filePath;
};

/** Throws unless the request came from the app's own top-level page. */
export const assertTrustedSender = (event: IpcMainInvokeEvent) => {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null || !isTrustedRendererUrl(frame.url)) {
    throw new IpcValidationError('Request refused: unknown sender.');
  }
};

const MAX_STRING = 4096;
const MAX_CONFIG_KEYS = 200;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export const asString = (
  value: unknown,
  name: string,
  maxLength = MAX_STRING,
): string => {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value;
};

export const asOptionalString = (
  value: unknown,
  name: string,
  maxLength = MAX_STRING,
): string | undefined =>
  value === undefined || value === null
    ? undefined
    : asString(value, name, maxLength);

export const asBoolean = (value: unknown, name: string): boolean => {
  if (typeof value !== 'boolean') {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value;
};

export const asOptionalBoolean = (
  value: unknown,
  name: string,
): boolean | undefined =>
  value === undefined ? undefined : asBoolean(value, name);

/** Node, package and spec IDs: UUIDs or short slugs such as `geth`. */
export const asId = (value: unknown, name = 'ID'): string => {
  if (
    typeof value !== 'string' ||
    FORBIDDEN_KEYS.has(value) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value)
  ) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value;
};

export const asOneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T => {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value as T;
};

export const asNonNegativeInteger = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/**
 * Config values are strings, or string lists for multiple-choice settings.
 * Keys must be plain names; values are copied into a fresh object.
 */
export const asConfigValues = (
  value: unknown,
  name = 'settings',
): ConfigValuesMap | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) throw new IpcValidationError(`Invalid ${name}.`);
  const entries = Object.entries(value);
  if (entries.length > MAX_CONFIG_KEYS) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  const result: Record<string, string | string[]> = {};
  for (const [key, entry] of entries) {
    if (FORBIDDEN_KEYS.has(key) || !/^[A-Za-z0-9_.-]{1,128}$/u.test(key)) {
      throw new IpcValidationError(`Invalid ${name}.`);
    }
    if (entry === undefined || entry === null) continue;
    if (Array.isArray(entry)) {
      result[key] = entry.map((item) => asString(item, name));
    } else {
      result[key] = asString(entry, name);
    }
  }
  return result as ConfigValuesMap;
};

/** Reads `object[key]` only if object is a plain object. */
export const getField = (object: unknown, key: string): unknown =>
  isPlainObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;

export const asPlainObject = (
  value: unknown,
  name: string,
): Record<string, unknown> => {
  if (!isPlainObject(value)) throw new IpcValidationError(`Invalid ${name}.`);
  return value;
};

export const asArray = (
  value: unknown,
  name: string,
  maxLength = 20,
): unknown[] => {
  if (!Array.isArray(value) || value.length > maxLength) {
    throw new IpcValidationError(`Invalid ${name}.`);
  }
  return value;
};
