import type { NodeId, NodeRuntime } from '../../common/node';
import store from './store';

const KEY = 'operationJournalV1';
type Ownership = NonNullable<NodeRuntime['storageOwnership']>;

export type JournalResource = {
  id: NodeId;
  dataDir?: string;
  storageOwnership?: Ownership;
};

type Operation =
  | { kind: 'create-package'; stage: 'creating' | 'publishing' }
  | {
      kind: 'remove-node' | 'remove-package';
      stage: 'stopping' | 'removing-storage' | 'removing-records';
      deleteStorage: boolean;
    }
  | {
      kind: 'update-client';
      stage: 'updating' | 'configured';
      targetVersion: string;
      restart: boolean;
    };

export type JournalEntry = Operation & {
  id: NodeId;
  resources: JournalResource[];
};

const isResource = (value: unknown): value is JournalResource => {
  if (!value || typeof value !== 'object') return false;
  const resource = value as JournalResource;
  const ownership = resource.storageOwnership;
  return (
    typeof resource.id === 'string' &&
    /^[\w-]+$/.test(resource.id) &&
    (resource.dataDir === undefined || typeof resource.dataDir === 'string') &&
    (ownership === undefined ||
      (typeof resource.dataDir === 'string' &&
        ownership !== null &&
        typeof ownership.parentPath === 'string' &&
        typeof ownership.parentInode === 'string' &&
        typeof ownership.directoryInode === 'string'))
  );
};

const isEntry = (value: unknown): value is JournalEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as JournalEntry;
  if (
    !Array.isArray(entry.resources) ||
    !entry.resources.every(isResource) ||
    entry.resources[0]?.id !== entry.id ||
    new Set(entry.resources.map(({ id }) => id)).size !== entry.resources.length
  )
    return false;
  switch (entry.kind) {
    case 'create-package':
      return entry.stage === 'creating' || entry.stage === 'publishing';
    case 'remove-node':
    case 'remove-package':
      return (
        typeof entry.deleteStorage === 'boolean' &&
        ['stopping', 'removing-storage', 'removing-records'].includes(
          entry.stage,
        ) &&
        entry.resources.every(({ dataDir }) => dataDir)
      );
    case 'update-client':
      return (
        entry.resources.length === 1 &&
        typeof entry.targetVersion === 'string' &&
        typeof entry.restart === 'boolean' &&
        (entry.stage === 'updating' || entry.stage === 'configured')
      );
    default:
      return false;
  }
};

export const getJournalEntries = (): JournalEntry[] => {
  const entries: unknown = store.get(KEY);
  if (entries === undefined) return [];
  if (
    !Array.isArray(entries) ||
    !entries.every(isEntry) ||
    new Set(entries.flatMap(({ resources }) => resources.map(({ id }) => id)))
      .size !==
      entries.reduce((count, { resources }) => count + resources.length, 0)
  ) {
    throw new Error('The node operation journal could not be read safely.');
  }
  return entries;
};

export const getJournalEntryForNode = (id: NodeId) =>
  getJournalEntries().find(({ resources }) =>
    resources.some((resource) => resource.id === id),
  );

export const saveJournalEntry = (entry: JournalEntry) => {
  const other = getJournalEntries().filter(({ id }) => id !== entry.id);
  const ids = new Set(entry.resources.map(({ id }) => id));
  if (
    !isEntry(entry) ||
    other.some(({ resources }) => resources.some(({ id }) => ids.has(id)))
  ) {
    throw new Error('Cannot record overlapping node operations.');
  }
  store.set(KEY, [...other, entry]);
};

export const finishJournalEntry = (id: NodeId) => {
  store.set(
    KEY,
    getJournalEntries().filter((entry) => entry.id !== id),
  );
};

export const assertNoPendingOperation = (id: NodeId) => {
  if (getJournalEntryForNode(id)) {
    throw new Error(
      'An interrupted node operation needs attention before this client can start. See notifications and logs for details.',
    );
  }
};

export const journalResourceFor = ({
  id,
  runtime,
}: { id: NodeId; runtime: NodeRuntime }): JournalResource => ({
  id,
  dataDir: runtime.dataDir,
  storageOwnership: runtime.storageOwnership,
});

export const matchesJournalResource = (
  record: { id: NodeId; runtime: NodeRuntime },
  resource: JournalResource,
) =>
  record.id === resource.id &&
  record.runtime.dataDir === resource.dataDir &&
  record.runtime.storageOwnership?.parentPath ===
    resource.storageOwnership?.parentPath &&
  record.runtime.storageOwnership?.parentInode ===
    resource.storageOwnership?.parentInode &&
  record.runtime.storageOwnership?.directoryInode ===
    resource.storageOwnership?.directoryInode;

export const beginRemoval = (
  kind: 'remove-node' | 'remove-package',
  records: { id: NodeId; runtime: NodeRuntime }[],
  deleteStorage: boolean,
) => {
  const [root] = records;
  const previous = getJournalEntryForNode(root.id);
  if (
    previous &&
    (previous.id !== root.id ||
      previous.kind !== kind ||
      previous.resources.length !== records.length ||
      records.some(
        (record) =>
          !previous.resources.some((resource) =>
            matchesJournalResource(record, resource),
          ),
      ))
  )
    throw new Error(
      'The records no longer match the pending removal. Keep the node data and check the operation log.',
    );
  const entry = {
    kind,
    id: root.id,
    resources: records.map(journalResourceFor),
    deleteStorage,
    stage: 'stopping',
  } satisfies JournalEntry;
  saveJournalEntry(entry);
  return entry;
};
