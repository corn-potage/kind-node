import type { NodeId, NodeRuntime } from '../../common/node';
import store from './store';

const KEY = 'operationJournalV1';
const QUARANTINE_KEY = 'damagedOperationJournalV1';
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

const isNodeId = (id: unknown): id is NodeId =>
  typeof id === 'string' && /^[\w-]+$/.test(id);

const isResource = (value: unknown): value is JournalResource => {
  if (!value || typeof value !== 'object') return false;
  const resource = value as JournalResource;
  const ownership = resource.storageOwnership;
  return (
    isNodeId(resource.id) &&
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

const readResourceIds = (value: unknown): NodeId[] => {
  if (!value || typeof value !== 'object') return [];
  const { id, resources } = value as { id?: unknown; resources?: unknown };
  return [
    ...new Set(
      [
        id,
        ...(Array.isArray(resources)
          ? resources.map((resource) => resource?.id)
          : []),
      ].filter(isNodeId),
    ),
  ];
};

const readJournal = () => {
  const raw: unknown = store.get(KEY);
  const records: unknown[] =
    raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const ids = records.map(readResourceIds);
  const counts = new Map<NodeId, number>();
  for (const resourceIds of ids) {
    for (const id of resourceIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const entries: JournalEntry[] = [];
  const damaged: { record: unknown; ids: NodeId[] }[] = [];
  for (const [index, record] of records.entries()) {
    const resourceIds = ids[index];
    if (
      Array.isArray(raw) &&
      isEntry(record) &&
      resourceIds.every((id) => counts.get(id) === 1)
    ) {
      entries.push(record);
    } else {
      damaged.push({ record, ids: resourceIds });
    }
  }
  return {
    entries,
    damaged,
    unknownScope:
      (raw !== undefined && !Array.isArray(raw)) ||
      damaged.some(({ ids }) => ids.length === 0),
  };
};

export const getJournalEntries = () => readJournal().entries;

export const getDamagedJournalScope = () => {
  const { damaged, unknownScope } = readJournal();
  return { ids: [...new Set(damaged.flatMap(({ ids }) => ids))], unknownScope };
};

const journalIssueMessage =
  'KindNode could not safely read a saved operation for this node. Check the recovery notification and app log.';

export const getJournalEntryForNode = (id: NodeId) => {
  const { entries, unknownScope } = readJournal();
  if (unknownScope) return undefined;
  return entries.find(({ resources }) =>
    resources.some((resource) => resource.id === id),
  );
};

export const hasPendingJournalOperation = (id: NodeId) => {
  const { entries, damaged, unknownScope } = readJournal();
  return (
    unknownScope ||
    damaged.some((entry) => entry.ids.includes(id)) ||
    entries.some(({ resources }) =>
      resources.some((resource) => resource.id === id),
    )
  );
};

export const saveJournalEntry = (entry: JournalEntry) => {
  const { entries, damaged, unknownScope } = readJournal();
  if (!isEntry(entry))
    throw new Error('Cannot record an invalid node operation.');
  const ids = new Set(entry.resources.map(({ id }) => id));
  const keepDataRemoval =
    (entry.kind === 'remove-package' || entry.kind === 'remove-node') &&
    !entry.deleteStorage &&
    entry.stage === 'stopping';
  const overlapping = damaged.filter((record) =>
    record.ids.some((id) => ids.has(id)),
  );
  if (
    unknownScope ||
    overlapping.some(
      ({ ids: affected }) =>
        !keepDataRemoval || !affected.every((id) => ids.has(id)),
    )
  ) {
    throw new Error(journalIssueMessage);
  }
  const other = entries.filter((existing) => {
    if (existing.id === entry.id) return false;
    const [client] = existing.resources;
    if (!existing.resources.some(({ id }) => ids.has(id))) return true;
    // An explicit removal that keeps data can cancel an interrupted update.
    if (
      keepDataRemoval &&
      existing.kind === 'update-client' &&
      entry.resources.some(
        (resource) =>
          resource.id === client.id && sameStorage(resource, client),
      )
    )
      return false;
    throw new Error('Cannot record overlapping node operations.');
  });
  if (overlapping.length) {
    const saved: unknown = store.get(QUARANTINE_KEY);
    store.set(QUARANTINE_KEY, [
      ...(Array.isArray(saved) ? saved : []),
      ...overlapping.map(({ record }) => record),
    ]);
  }
  store.set(KEY, [
    ...other,
    ...damaged
      .filter((record) => !overlapping.includes(record))
      .map(({ record }) => record),
    entry,
  ]);
};

export const finishJournalEntry = (id: NodeId) => {
  const { entries, damaged } = readJournal();
  if (entries.some((entry) => entry.id === id)) {
    store.set(KEY, [
      ...entries.filter((entry) => entry.id !== id),
      ...damaged.map(({ record }) => record),
    ]);
  }
};

export const assertNoPendingOperation = (id: NodeId) => {
  if (getJournalEntryForNode(id)) {
    throw new Error(
      'An interrupted node operation needs attention before this client can start. See notifications and logs for details.',
    );
  }
  if (hasPendingJournalOperation(id)) throw new Error(journalIssueMessage);
};

export const journalResourceFor = ({
  id,
  runtime,
}: { id: NodeId; runtime: NodeRuntime }): JournalResource => ({
  id,
  dataDir: runtime.dataDir,
  storageOwnership: runtime.storageOwnership,
});

const sameStorage = (current: JournalResource, resource: JournalResource) =>
  current.id === resource.id &&
  current.dataDir === resource.dataDir &&
  current.storageOwnership?.parentPath ===
    resource.storageOwnership?.parentPath &&
  current.storageOwnership?.parentInode ===
    resource.storageOwnership?.parentInode &&
  current.storageOwnership?.directoryInode ===
    resource.storageOwnership?.directoryInode;

export const matchesJournalResource = (
  record: { id: NodeId; runtime: NodeRuntime },
  resource: JournalResource,
) => sameStorage(journalResourceFor(record), resource);

export const beginRemoval = (
  kind: 'remove-node' | 'remove-package',
  records: { id: NodeId; runtime: NodeRuntime }[],
  deleteStorage: boolean,
) => {
  const [root] = records;
  const previous = getJournalEntryForNode(root.id);
  const replacesUpdate =
    !deleteStorage &&
    kind === 'remove-node' &&
    previous?.kind === 'update-client' &&
    matchesJournalResource(root, previous.resources[0]);
  if (
    previous &&
    !replacesUpdate &&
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
