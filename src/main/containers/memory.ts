// Single-pair targets. Zero bytes means the VM's capacity is unknown.
const profiles = new Map<string, number>([
  ['teku-beacon', 8],
  ['besu', 6],
  ['nethermind', 4],
  ['geth', 4],
  ['prysm-beacon', 6],
  ['lodestar-beacon', 4],
  ['erigon', 8],
]);

export function applyMemory(
  spec: { env: string[]; command: string[] },
  id: string,
  policy: string | undefined,
  bytes: number,
) {
  const target = profiles.get(id);
  if (!target || !policy) return;
  const size =
    policy === 'Automatic' && bytes >= 23 * 2 ** 30
      ? target
      : [2, 4, 6, 8, 10, 12].find((n) => String(n) === policy);
  if (!size) return;

  const { command, env } = spec;
  const has = (key: string) => env.some((arg) => arg.startsWith(key + '='));
  if (id === 'geth' || id === 'nethermind') {
    const geth = id === 'geth';
    const flag = geth ? '--cache' : '--Init.MemoryHint';
    if (
      has(geth ? 'GETH_CACHE' : 'NETHERMIND_INITCONFIG_MEMORYHINT') ||
      command.some((arg) => /^--(cache|init[.-]memoryhint)(=|$)/i.test(arg))
    )
      return;
    command.push(`${flag}=${size * (geth ? 1024 : 2 ** 30)}`);
  } else if (id === 'prysm-beacon' || id === 'erigon') {
    if (!has('GOMEMLIMIT')) env.push(`GOMEMLIMIT=${size}GiB`);
  } else if (id === 'lodestar-beacon') {
    if (!has('NODE_OPTIONS'))
      env.push(`NODE_OPTIONS=--max-old-space-size=${size * 1024}`);
  } else {
    const keys = [
      'JAVA_OPTS',
      'BESU_OPTS',
      'JAVA_TOOL_OPTIONS',
      'JDK_JAVA_OPTIONS',
      '_JAVA_OPTIONS',
    ];
    if (keys.some(has)) return;
    const key = id === 'besu' ? 'BESU_OPTS' : 'JAVA_OPTS';
    env.push(`${key}=-Xmx${size}g`);
  }
}
