/**
 * Helpers for building process arguments without a shell.
 *
 * Commands are passed to child processes as an executable and an argument
 * array, so user-supplied values (paths, URLs, free text) are never parsed by
 * a shell. Bundled node specifications still describe some fixed flags as
 * strings, such as `--http.addr 0.0.0.0`. Those trusted strings are split
 * into arguments here with simple quoting rules and no shell expansion.
 */

const SHELL_SYNTAX = /[$`;|&<>()\r\n]/u;

/**
 * Splits a trusted, bundled argument string into arguments. Supports single
 * quotes, double quotes and backslash escapes inside double quotes. Throws
 * on shell syntax such as `$(...)`, pipes or redirects, because nothing
 * would expand it.
 */
export const splitTrustedArgs = (input: string | undefined) =>
  tokenizeArgs(input, true);

// Additional CLI flags are passed directly to the client, never to a shell.
// Preserve literal punctuation (including '&' in URLs) without expanding it.
export const splitCliInput = (input: string) => tokenizeArgs(input, false);

const tokenizeArgs = (
  input: string | undefined,
  rejectShellSyntax: boolean,
): string[] => {
  if (!input) return [];
  const args: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: '"' | "'" | undefined;

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') {
        quote = undefined;
      } else if (
        char === '\\' &&
        (input[i + 1] === '"' || input[i + 1] === '\\')
      ) {
        current += input[i + 1];
        i++;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
    } else if (/\s/u.test(char)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
    } else if (rejectShellSyntax && SHELL_SYNTAX.test(char)) {
      throw new Error(`Unsupported shell syntax in node arguments: ${input}`);
    } else {
      current += char;
      hasToken = true;
    }
  }
  if (quote) {
    throw new Error('Unclosed quote in node arguments.');
  }
  if (hasToken) args.push(current);
  return args;
};

/**
 * Appends a single user-supplied value to trusted prefix arguments. A prefix
 * ending in whitespace (`--datadir `) makes the value its own argument; a
 * prefix such as `--datadir=` is joined with the value into one argument.
 */
export const appendValueToPrefix = (
  prefix: string | undefined,
  value: string,
): string[] => {
  if (!prefix) return [value];
  const prefixArgs = splitTrustedArgs(prefix);
  if (prefixArgs.length === 0) return [value];
  if (/\s$/u.test(prefix)) return [...prefixArgs, value];
  const last = prefixArgs.pop() as string;
  return [...prefixArgs, `${last}${value}`];
};

/**
 * Earlier versions ran commands through a shell, so stored values were
 * sometimes wrapped in double quotes (for example `"*"`). The shell removed
 * that quoting; remove it here so the value means the same thing.
 */
export const unwrapShellQuotes = (value: string): string => {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
};

const SAFE_DISPLAY_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/u;

/** Quotes one argument for display as a POSIX shell command. */
export const quoteArgForDisplay = (arg: string): string => {
  if (arg !== '' && SAFE_DISPLAY_ARG.test(arg)) return arg;
  return `'${arg.replace(/'/gu, `'\\''`)}'`;
};

/**
 * POSIX shell quoting, for the few places that must hand a script to a shell
 * (sudo prompts). Prefer argument arrays everywhere else.
 */
export const quoteForPosixShell = quoteArgForDisplay;

/**
 * Formats an executable and its arguments as a copyable shell command. Only
 * for showing to people; commands are run from the argument array itself.
 */
export const formatCommandForDisplay = (
  executable: string,
  args: string[],
): string => [executable, ...args].map(quoteArgForDisplay).join(' ');

/** Returns a TCP/UDP port number as a string, or throws. */
export const assertPort = (value: unknown): string => {
  const text = String(value ?? '').trim();
  const port = Number(text);
  if (!/^\d{1,5}$/u.test(text) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${text}`);
  }
  return String(port);
};

/** Container IDs and names: letters, digits, `_`, `.` and `-`. */
export const assertContainerReference = (value: unknown): string => {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/u.test(value)
  ) {
    throw new Error('Invalid container reference.');
  }
  return value;
};

/** PowerShell single-quoted string; wildcards in -Path still apply. */
export const quoteForPowerShell = (value: string): string =>
  `'${value.replace(/'/gu, "''")}'`;
