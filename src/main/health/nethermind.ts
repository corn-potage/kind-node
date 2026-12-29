import { stripVTControlCharacters } from 'node:util';
import { getContainerRuntime } from '../containers/runtime';

// Only compare state actually downloaded. Announcements of new blocks and
// repeated pivot checks can continue when the local state download is stuck.
export const snapProgress = (tail: string) => {
  const lines = stripVTControlCharacters(tail).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const match =
      /\bSnap\s+State Ranges \(Phase ([12]) of 2\):\s*\(?\s*(\d{1,3}(?:\.\d+)?)\s*%/iu.exec(
        lines[i],
      );
    if (match && Number(match[2]) <= 100)
      return (Number(match[1]) - 1) * 100 + Number(match[2]);
  }
};

// Keep the log read off the RPC critical path. Only a number survives each
// read and only one request per active container can be outstanding.
export const createSnapSampler = (
  read = (id: string) => getContainerRuntime().recentLogs(id, 80),
) => {
  let next = 0;
  let busy = false;
  let value: number | undefined;
  return (id: string, now: number) => {
    if (!busy && now >= next) {
      busy = true;
      next = now + 120000;
      void Promise.resolve()
        .then(() => read(id))
        .then((tail) => {
          value = snapProgress(tail);
        })
        .catch(() => {
          value = undefined;
        })
        .finally(() => {
          busy = false;
        });
    }
    return value;
  };
};
