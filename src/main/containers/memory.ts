// Allow for RAM reserved by firmware on nominal 8/16/24 GiB machines.
// Zero means VM capacity is unknown. Never infer it from host RAM.
function automaticHeap(teku: boolean, bytes: number) {
  const gib = bytes / 2 ** 30;
  if (gib >= 23) return 8;
  // Leave room for the execution client instead of forcing Teku's
  // recommended 8 GiB heap on a smaller machine.
  if (teku) return;
  if (gib >= 15) return 5;
  if (gib >= 7) return 3;
}

export function applyMemory(
  spec: { env: string[] },
  id: string,
  policy: string | undefined,
  bytes: number,
) {
  const teku = id === 'teku-beacon';
  if (!teku && id !== 'besu') return;
  const size =
    policy === 'Automatic'
      ? automaticHeap(teku, bytes)
      : [3, 4, 5, 6, 7, 8, 10, 12].find((n) => String(n) === policy);
  if (!size) return;

  const key = teku ? 'JAVA_OPTS' : 'BESU_OPTS';
  const keys = [
    key,
    'JAVA_OPTS',
    'JAVA_TOOL_OPTIONS',
    'JDK_JAVA_OPTIONS',
    '_JAVA_OPTIONS',
  ];
  if (spec.env.some((entry) => keys.includes(entry.split('=', 1)[0]))) return;
  spec.env.push(`${key}=-Xmx${size}g`);
}
