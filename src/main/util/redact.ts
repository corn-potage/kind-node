/**
 * Removes credentials and private endpoint details from text before it is
 * logged or exported for debugging. Errs on the side of hiding too much.
 */

export const REDACTED = '<redacted>';

const SENSITIVE_NAME =
  '[A-Za-z0-9_.-]*(?:secret|token|password|passwd|passphrase|api[_-]?key|apikey|authorization|credential|private[_-]?key|mnemonic|claim)[A-Za-z0-9_.-]*';

// user:password@ in URLs
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/giu;
// Query string values (?key=... or &key=...)
const URL_QUERY_VALUE = /([?&][^=\s&#'"]+=)[^\s&#'"]+/gu;
// Long opaque path segments in URLs, such as provider API keys (/v3/<key>)
const URL_PATH_TOKEN =
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/'"]+(?:\/[^\s/'"]*)*?\/)([A-Za-z0-9_-]{24,})(?=[/\s'"?#]|$)/giu;
// NAME=value where NAME looks sensitive (environment variables, flags)
const SENSITIVE_ASSIGNMENT = new RegExp(
  `((?:^|[\\s'"])-{0,2}${SENSITIVE_NAME}=)(?:'[^']*'|"[^"]*"|[^\\s'"]+)`,
  'giu',
);
// --sensitive-flag value
const SENSITIVE_FLAG_VALUE = new RegExp(
  `((?:^|\\s)--?${SENSITIVE_NAME}\\s+)(?!-)(?:'[^']*'|"[^"]*"|[^\\s'"]+)`,
  'giu',
);
// "secretKey": "value" in JSON
const SENSITIVE_JSON_VALUE = new RegExp(
  `("${SENSITIVE_NAME}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`,
  'giu',
);

export const redactText = (text: string): string => {
  let result = text;
  // Repeat path-token redaction for URLs with more than one token segment.
  for (let i = 0; i < 3; i++) {
    const next = result.replace(URL_PATH_TOKEN, `$1${REDACTED}`);
    if (next === result) break;
    result = next;
  }
  return result
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(URL_QUERY_VALUE, `$1${REDACTED}`)
    .replace(SENSITIVE_ASSIGNMENT, `$1${REDACTED}`)
    .replace(SENSITIVE_FLAG_VALUE, `$1${REDACTED}`)
    .replace(SENSITIVE_JSON_VALUE, `$1"${REDACTED}"`);
};

export const redactCommand = redactText;

const SENSITIVE_KEY = new RegExp(`^${SENSITIVE_NAME}$`, 'iu');

/**
 * Deep-copies a value for export, hiding sensitive keys and redacting
 * credentials found inside strings.
 */
export const redactValue = (value: unknown, depth = 0): unknown => {
  if (depth > 20) return REDACTED;
  if (typeof value === 'string') return redactText(value);
  if (value instanceof Error) {
    const copy = new Error(redactText(value.message));
    copy.name = value.name;
    copy.stack = value.stack ? redactText(value.stack) : undefined;
    return copy;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, depth + 1));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        SENSITIVE_KEY.test(key) && entry !== undefined && entry !== null
          ? REDACTED
          : redactValue(entry, depth + 1),
      ]),
    );
  }
  return value;
};
