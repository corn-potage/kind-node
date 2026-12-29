import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkDataCompatibility,
  newerVersion,
  parseClientVersion,
} from '../../common/dataCompatibility';
import type Node from '../../common/node';
import { type ClientUpgrade, NodeStatus } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import {
  onContainerEvent,
  setUpgradedClientExitHandler,
} from '../../main/containerEvents';
import { getRetainedImageReference } from '../../main/containers/containerSpec';
import {
  getImageVersion,
  prepareNodeStart,
  startNodeContainer,
} from '../../main/containers/nodeContainers';
import {
  type ContainerRuntime,
  type ContainerSpec,
  setContainerRuntime,
} from '../../main/containers/runtime';
import {
  applyRollback,
  assessRollback,
  completeUpgrade,
  markNeedsRepair,
} from '../../main/upgradeRecovery';

const { nodes } = vi.hoisted(() => ({ nodes: new Map<string, Node>() }));

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/containers/containerMonitoring', () => ({
  ensureContainerEventWatch: vi.fn(),
}));
vi.mock('../../main/containers/containerOwnership', () => ({
  removeNodeContainers: vi.fn(),
}));
vi.mock('../../main/ports', () => ({
  assignPortsToNode: vi.fn(async (node: Node) => node),
}));
vi.mock('../../main/nodePackageStatus', () => ({
  refreshNodePackageStatusForService: vi.fn(),
}));
vi.mock('../../main/state/notifications', () => ({ addNotification: vi.fn() }));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackageByServiceNodeId: vi.fn(),
}));
vi.mock('../../main/state/nodes', () => ({
  getNode: (id: string) => nodes.get(id),
  getNodes: () => [...nodes.values()],
  updateNode: (node: Node) => nodes.set(node.id, structuredClone(node)),
}));

describe('data compatibility', () => {
  it('reads versions from tags and client version strings', () => {
    expect(parseClientVersion('v1.14.11')).toEqual([1, 14, 11]);
    expect(parseClientVersion('Geth/v1.16.7-stable-b9f3a3d9/linux')).toEqual([
      1, 16, 7,
    ]);
    expect(parseClientVersion('erigon/3.0.4/linux-amd64')).toEqual([3, 0, 4]);
    expect(parseClientVersion('latest')).toBeUndefined();
    expect(newerVersion('v1.2.3', 'v1.10.0')).toBe('v1.10.0');
    expect(newerVersion('v1.2.3', 'latest')).toBe('v1.2.3');
  });

  it('refuses to cross a data format boundary in either direction', () => {
    expect(
      checkDataCompatibility('erigon', 'v2.60.10', 'v3.0.0'),
    ).toMatchObject({ compatible: false, known: true });
    expect(checkDataCompatibility('erigon', 'v3.2.1', 'v2.61.0')).toMatchObject(
      { compatible: false },
    );
    expect(checkDataCompatibility('erigon', 'v3.0.0', 'v3.2.1')).toMatchObject({
      compatible: true,
    });
  });

  it('allows what it cannot judge, as clients migrate their data forward', () => {
    expect(checkDataCompatibility('geth', 'v1.14.0', 'v1.16.0')).toEqual({
      compatible: true,
      known: false,
    });
    expect(checkDataCompatibility('erigon', undefined, 'v3.0.0')).toEqual({
      compatible: true,
      known: false,
    });
    expect(checkDataCompatibility('geth', 'v1.16.0', 'v1.16.0')).toEqual({
      compatible: true,
      known: true,
    });
  });
});

const upgrade = (overrides: Partial<ClientUpgrade> = {}): ClientUpgrade => ({
  from: { id: 'old-image', version: 'v1.0.0', specVersion: '1.0.0' },
  to: { id: 'new-image', version: 'v2.0.0', specVersion: '1.0.0' },
  startedAtMs: 1,
  ran: true,
  ...overrides,
});

describe('rollback decisions', () => {
  it('goes back only when the previous version can open the data', () => {
    expect(assessRollback(upgrade({ ran: false })).safe).toBe(true);
    expect(
      assessRollback(
        upgrade({
          to: { id: 'old-image', version: 'v1.0.0', specVersion: '2.0.0' },
        }),
      ).safe,
    ).toBe(true);
    expect(
      assessRollback(
        upgrade({
          to: { id: 'rebuilt', version: 'v1.0.0', specVersion: '1.0.0' },
        }),
      ).safe,
    ).toBe(true);
    const unsafe = assessRollback(upgrade());
    expect(unsafe.safe).toBe(false);
    expect(unsafe.reason).toContain('v2.0.0 may already have updated the data');
    expect(assessRollback(upgrade({ to: { specVersion: '2.0.0' } })).safe).toBe(
      false,
    );
  });

  it('restores the previous spec, settings and image', () => {
    const node = client();
    node.spec.version = '2.0.0';
    node.config.configValuesMap = { serviceVersion: 'v2.0.0' };
    node.runtime.upgrade = upgrade({
      from: {
        id: 'old-image',
        reference: 'example/client:v1.0.0',
        version: 'v1.0.0',
        specVersion: '1.0.0',
        spec: { ...node.spec, version: '1.0.0' },
        configValuesMap: { serviceVersion: 'v1.0.0' },
      },
    });
    const restored = applyRollback(node, 'old-image');
    expect(restored.spec.version).toBe('1.0.0');
    expect(restored.config.configValuesMap).toEqual({
      serviceVersion: 'v1.0.0',
    });
    expect(restored.runtime).toMatchObject({
      pinnedImageId: 'old-image',
      image: { id: 'old-image', version: 'v1.0.0' },
    });
    expect(restored.runtime.upgrade).toBeUndefined();
    expect(restored.updateAvailable).toBe(true);
  });

  it('records a repair path and stops automatic restarts', () => {
    const node = client();
    node.runtime.upgrade = upgrade();
    const repaired = markNeedsRepair(node, 'it stopped', 'Reason.', 5);
    expect(repaired.stoppedBy).toBe('user');
    expect(repaired.lastError?.message).toContain('Client v2.0.0');
    expect(repaired.runtime.upgrade?.failure?.timestampMs).toBe(5);
  });

  it('records the version a client reported once it passes', () => {
    const node = client();
    node.runtime.image = { reference: 'example/client:latest', id: 'new' };
    node.runtime.dataVersion = 'v1.0.0';
    node.runtime.upgrade = upgrade();
    const done = completeUpgrade(node, 'Client/v2.0.1-stable');
    expect(done.runtime.upgrade).toBeUndefined();
    expect(done.runtime.dataVersion).toBe('Client/v2.0.1-stable');
    expect(done.runtime.image?.version).toBe('Client/v2.0.1-stable');
  });
});

const client = (specId = 'client', tag = 'latest'): Node => ({
  id: 'node-1',
  spec: {
    specId,
    version: '1.0.0',
    displayName: 'Client',
    execution: {
      executionTypes: ['docker'],
      defaultExecutionType: 'docker',
      imageName: 'example/client',
      defaultImageTag: tag,
      input: { docker: { containerVolumePath: '/data' } },
    },
  } as unknown as NodeSpecification,
  status: NodeStatus.stopped,
  config: { configValuesMap: {} },
  runtime: {
    dataDir: '/storage/client',
    initialized: true,
    usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
  },
  createdTimestampMs: 1,
});

// Images by reference or ID, with the version label each one carries.
const fakeRuntime = (
  images: Record<string, { id: string; version?: string }>,
) => {
  const runs: ContainerSpec[] = [];
  const tags: [string, string][] = [];
  const identity = (reference: string) => {
    const image =
      images[reference] ??
      Object.values(images).find(({ id }) => id === reference);
    if (!image) throw new Error(`No image ${reference}`);
    return {
      id: image.id,
      digests: [] as string[],
      labels: image.version
        ? { 'org.opencontainers.image.version': image.version }
        : ({} as Record<string, string>),
    };
  };
  const runtime = {
    displayName: 'Fake',
    prepare: vi.fn(async () => true),
    inspect: vi.fn(async () => ({
      imageId: 'sha256:old',
      image: 'example/client:latest',
    })),
    imageExists: vi.fn(async (reference: string) => {
      try {
        identity(reference);
        return true;
      } catch {
        return false;
      }
    }),
    pullImage: vi.fn(async () => {}),
    inspectImage: vi.fn(async (reference: string) => identity(reference)),
    tagImage: vi.fn(async (id: string, reference: string) => {
      tags.push([id, reference]);
    }),
    untagImage: vi.fn(async () => {}),
    run: vi.fn(async (spec: ContainerSpec) => {
      runs.push(spec);
      return 'container-id';
    }),
  };
  setContainerRuntime(runtime as unknown as ContainerRuntime);
  return { runtime, runs, tags };
};

beforeEach(() => {
  nodes.clear();
  vi.clearAllMocks();
});

describe('starting a client with a changed image', () => {
  it('keeps the previous image and records the version change before it runs', async () => {
    const { runs, tags, runtime } = fakeRuntime({
      'example/client:latest': { id: 'sha256:new', version: 'v2.0.0' },
      'sha256:old': { id: 'sha256:old', version: 'v1.0.0' },
    });
    const node = client();
    node.runtime.image = {
      reference: 'example/client:latest',
      id: 'sha256:old',
      version: 'v1.0.0',
    };
    node.runtime.dataVersion = 'v1.0.0';
    nodes.set(node.id, node);
    node.runtime.upgrade = {
      from: { ...node.runtime.image, specVersion: '1.0.0' },
      to: { specVersion: '1.1.0' },
      ran: false,
      startedAtMs: 1,
    };
    // The record is saved as having run before the client starts.
    runtime.run.mockImplementationOnce(async (spec: ContainerSpec) => {
      expect(nodes.get(node.id)?.runtime.upgrade?.ran).toBe(true);
      runs.push(spec);
      return 'container-id';
    });

    await startNodeContainer(node);

    expect(tags).toEqual([['sha256:old', getRetainedImageReference(node)]]);
    expect(runs[0].image).toBe('sha256:new');
    expect(node.runtime.upgrade).toMatchObject({
      from: { id: 'sha256:old', version: 'v1.0.0' },
      to: { id: 'sha256:new', version: 'v2.0.0' },
      ran: true,
    });
    expect(node.runtime.dataVersion).toBe('v2.0.0');
  });

  it('treats the local image as the previous version of an older record', async () => {
    const images: Record<string, { id: string; version?: string }> = {
      'example/client:latest': { id: 'sha256:old', version: 'v1.0.0' },
      'sha256:old': { id: 'sha256:old', version: 'v1.0.0' },
    };
    const { runtime, runs } = fakeRuntime(images);
    runtime.pullImage.mockImplementationOnce(async () => {
      images['example/client:latest'] = { id: 'sha256:new', version: 'v2.0.0' };
    });
    const node = client();

    await startNodeContainer(node);

    expect(runtime.pullImage).not.toHaveBeenCalled();
    expect(runs[0].image).toBe('sha256:old');
    expect(node.runtime.upgrade).toBeUndefined();
  });

  it('starts with the local image when the registry is unreachable', async () => {
    const { runtime, runs } = fakeRuntime({
      'example/client:latest': { id: 'sha256:local' },
    });
    runtime.pullImage.mockRejectedValueOnce(new Error('network unreachable'));
    await startNodeContainer(client());
    expect(runs).toHaveLength(1);
  });

  it('keeps the version a client had when a moved tag can’t open its data', async () => {
    const { runs, tags } = fakeRuntime({
      'example/client:latest': { id: 'sha256:v3', version: 'v3.0.0' },
      'sha256:v2': { id: 'sha256:v2', version: 'v2.60.0' },
    });
    const node = client('erigon');
    node.runtime.image = {
      reference: 'example/client:latest',
      id: 'sha256:v2',
      version: 'v2.60.0',
    };
    node.runtime.dataVersion = 'v2.60.0';
    node.runtime.upgrade = {
      from: { ...node.runtime.image, specVersion: '1.0.0' },
      to: { specVersion: '1.1.0' },
      ran: false,
      startedAtMs: 1,
    };
    await startNodeContainer(node);

    expect(runs[0].image).toBe('sha256:v2');
    expect(node.runtime.pinnedImageId).toBe('sha256:v2');
    expect(tags).toContainEqual(['sha256:v2', getRetainedImageReference(node)]);
    expect(node.runtime.upgrade).toBeUndefined();
    expect(node.runtime.dataVersion).toBe('v2.60.0');
  });

  it('refuses to downgrade after an incompatible database change', async () => {
    const { runs } = fakeRuntime({
      'example/client:v2.61.0': { id: 'sha256:v2', version: 'v2.61.0' },
    });
    const node = client('erigon', 'v2.61.0');
    // Erigon 3 already opened and converted this data.
    node.runtime.dataVersion = 'v3.0.4';

    await expect(startNodeContainer(node)).rejects.toThrow(
      'v2.61.0 can’t open the data that v3.0.4 uses',
    );
    expect(runs).toEqual([]);
  });

  it('runs the retained image after going back to it', async () => {
    const { runs, runtime } = fakeRuntime({
      'example/client:latest': { id: 'sha256:new', version: 'v2.0.0' },
      'sha256:old': { id: 'sha256:old', version: 'v1.0.0' },
    });
    const node = client();
    node.runtime.pinnedImageId = 'sha256:old';
    node.runtime.image = {
      reference: 'sha256:old',
      id: 'sha256:old',
      version: 'v1.0.0',
    };

    await startNodeContainer(node);

    expect(runtime.pullImage).not.toHaveBeenCalled();
    expect(runs[0].image).toBe('sha256:old');
    expect(node.runtime.upgrade).toBeUndefined();
  });
});

describe('a client exiting during its checks', () => {
  it('hands the client to upgrade recovery instead of only warning', () => {
    const handler = vi.fn();
    setUpgradedClientExitHandler(handler);
    const node = client();
    node.status = NodeStatus.running;
    node.runtime.processIds = ['container-1'];
    node.runtime.upgrade = upgrade();
    nodes.set(node.id, node);

    onContainerEvent('container-1', 'died');

    expect(handler).toHaveBeenCalledWith(node.id);
    expect(nodes.get(node.id)?.status).toBe(NodeStatus.errorRunning);
  });
});

describe('image versions', () => {
  const identity = (labels: Record<string, string>) => ({
    id: 'sha256:x',
    digests: [] as string[],
    labels,
  });

  it('prefers a version tag, then the image’s own version label', () => {
    expect(
      getImageVersion(identity({ version: '1.17.12-stable' }), 'geth:v1.16.0'),
    ).toBe('v1.16.0');
    expect(
      getImageVersion(identity({ version: '1.17.12-stable' }), 'geth:stable'),
    ).toBe('1.17.12-stable');
    expect(
      getImageVersion(
        identity({ 'org.opencontainers.image.version': 'v2.0.1' }),
        'client:latest',
      ),
    ).toBe('v2.0.1');
  });

  it('ignores the version a base image labelled', () => {
    // Lighthouse images carry Ubuntu's labels.
    const ubuntu = {
      'org.opencontainers.image.ref.name': 'ubuntu',
      'org.opencontainers.image.version': '24.04.1',
    };
    expect(getImageVersion(identity(ubuntu), 'lighthouse:latest')).toBe(
      undefined,
    );
    expect(getImageVersion(identity({}), 'client:latest')).toBe(undefined);
  });
});

it('protects a legacy Erigon data directory when latest moves across the boundary', async () => {
  const images: Record<string, { id: string; version: string }> = {
    'example/client:latest': { id: 'sha256:old', version: 'v2.60.0' },
    'sha256:old': { id: 'sha256:old', version: 'v2.60.0' },
  };
  const { runtime, runs } = fakeRuntime(images);
  runtime.pullImage.mockImplementationOnce(async () => {
    images['example/client:latest'] = { id: 'sha256:new', version: 'v3.0.0' };
  });
  const node = client('erigon');
  node.lastStartedTimestampMs = 1;
  await startNodeContainer(node);
  expect(runs[0].image).toBe('sha256:old');
});

it('uses the recorded legacy container when another pull already moved its tag', async () => {
  const { runtime, runs } = fakeRuntime({
    'example/client:latest': { id: 'sha256:new', version: 'v3.0.0' },
    'sha256:old': { id: 'sha256:old', version: 'v2.60.0' },
  });
  const node = client('erigon');
  node.runtime.processIds = ['previous-container'];
  runtime.pullImage.mockImplementationOnce(async () => {
    expect(nodes.get(node.id)?.runtime.dataVersion).toBe('v2.60.0');
  });
  await startNodeContainer(node);
  expect(runtime.inspect).toHaveBeenCalledWith('previous-container');
  expect(runs[0].image).toBe('sha256:old');
});

it('does not infer a data version from an unrelated local tag for a fresh node', async () => {
  const images = {
    'example/client:latest': { id: 'sha256:old', version: 'v2.60.0' },
    'sha256:old': { id: 'sha256:old', version: 'v2.60.0' },
  };
  const { runtime, runs } = fakeRuntime(images);
  const node = client('erigon');
  node.runtime.initialized = false;
  runtime.pullImage.mockImplementationOnce(async () => {
    images['example/client:latest'] = { id: 'sha256:new', version: 'v3.0.0' };
  });
  await startNodeContainer(node);
  expect(runs[0].image).toBe('sha256:new');
  expect(node.runtime.upgrade).toBeUndefined();
});

it('keeps the old image identity when network migration removes the container', async () => {
  const { runtime, runs } = fakeRuntime({
    'example/client:latest': { id: 'sha256:new', version: 'v3.0.0' },
    'sha256:old': { id: 'sha256:old', version: 'v2.60.0' },
  });
  const node = client('erigon');
  node.runtime.processIds = ['previous-container'];
  const prepared = await prepareNodeStart(node);
  const migrated = nodes.get(node.id);
  migrated.runtime.processIds = undefined;
  await startNodeContainer(migrated, prepared);
  expect(runtime.inspect).toHaveBeenCalledOnce();
  expect(runtime.pullImage).not.toHaveBeenCalled();
  expect(runs[0].image).toBe('sha256:old');
});

it('does not start an unsafe rollback when a tag moves back during verification', async () => {
  const { runs } = fakeRuntime({
    'example/client:latest': { id: 'old-image', version: 'v1.0.0' },
  });
  const node = client();
  node.runtime.upgrade = upgrade();
  node.runtime.image = {
    reference: 'example/client:latest',
    id: 'new-image',
    version: 'v2.0.0',
  };
  nodes.set(node.id, node);
  await expect(startNodeContainer(node)).rejects.toThrow('previous image');
  expect(runs).toEqual([]);
  expect(nodes.get(node.id)?.runtime.upgrade?.ran).toBe(true);
});

it('runs the image it checked if the same tag moves during startup', async () => {
  const images: Record<string, { id: string; version: string }> = {
    'example/client:latest': { id: 'sha256:old', version: 'v2.60.0' },
    'sha256:old': { id: 'sha256:old', version: 'v2.60.0' },
  };
  const { runtime } = fakeRuntime(images);
  const node = client('erigon');
  node.runtime.dataVersion = 'v2.60.0';
  node.runtime.image = {
    reference: 'example/client:latest',
    ...images['sha256:old'],
  };
  let actualId = '';
  runtime.run.mockImplementationOnce(async (spec) => {
    images['example/client:latest'] = { id: 'sha256:new', version: 'v3.0.0' };
    actualId = images[spec.image]?.id ?? spec.image;
    return 'test-container';
  });
  await startNodeContainer(node);
  expect(actualId).toBe(node.runtime.image.id);
});

it('starts the staged immutable target even if latest moves after approval', async () => {
  const { runtime, runs } = fakeRuntime({
    'example/client:latest': { id: 'third' },
    old: { id: 'old' },
    approved: { id: 'approved' },
  });
  const node = client();
  const reference = 'example/client:latest';
  node.runtime.image = { id: 'old', reference };
  node.runtime.upgrade = {
    from: { ...node.runtime.image, specVersion: '1.0.0' },
    to: { id: 'approved', reference, specVersion: '1.0.0' },
    ran: false,
    startedAtMs: 1,
  };
  await startNodeContainer(node);
  expect(runtime.pullImage).not.toHaveBeenCalled();
  expect(runs[0].image).toBe('approved');
  expect(node.runtime.image.id).toBe('approved');
});
