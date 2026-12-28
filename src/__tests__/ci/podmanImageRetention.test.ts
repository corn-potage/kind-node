import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import type Node from '../../common/node';
import { getRetainedImageReference } from '../../main/containers/containerSpec';
import { getImageVersion } from '../../main/containers/nodeContainers';
import { setContainerRuntime } from '../../main/containers/runtime';
import { runCommand } from '../../main/podman/podman';
import { podmanRuntime } from '../../main/podman/podmanRuntime';

/**
 * Checks with real Podman that the tag KindNode gives a client's previous
 * image keeps it when the client's tag moves to a new image, which would
 * otherwise leave the previous image dangling and prunable.
 *
 * Opt-in, because it builds images:
 *   KINDNODE_REAL_PODMAN_TEST=1 npm run testCi -- podmanImageRetention
 * It builds tiny local images from scratch, needs no network and removes
 * only the images it built.
 */
const enabled = process.env.KINDNODE_REAL_PODMAN_TEST === '1';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../main/messenger.js', () => ({ CHANNELS: {}, send: vi.fn() }));
vi.mock('../../main/containerEvents', () => ({ onContainerEvent: vi.fn() }));
vi.mock('../../main/processExit', () => ({ killChildProcess: vi.fn() }));
vi.mock('../../main/podman/machine', () => ({ getKindNodeMachine: vi.fn() }));
vi.mock('../../main/containers/metricsPolling', () => ({
  initialize: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({
  default: vi.fn(),
  onStartUp: vi.fn(),
}));
vi.mock('../../main/ports', () => ({ assignPortsToNode: vi.fn() }));
vi.mock('../../main/state/nodes', () => ({
  updateNode: vi.fn(),
  getNode: vi.fn(),
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackageByServiceNodeId: vi.fn(),
}));

setContainerRuntime(podmanRuntime);

const runId = randomUUID().slice(0, 8);
const floating = `localhost/kindnode-test-${runId}/client:latest`;
const client = { id: `retention-${runId}` } as Node;
const built = new Set<string>();

/** Builds a one-file image with a version label under the floating tag. */
const build = async (version: string) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kindnode-image-'));
  try {
    await writeFile(path.join(dir, 'version'), version);
    await writeFile(
      path.join(dir, 'Containerfile'),
      `FROM scratch\nCOPY version /version\nLABEL org.opencontainers.image.version=${version}\n`,
    );
    await runCommand(['build', '--quiet', '--tag', floating, dir]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const { id } = await podmanRuntime.inspectImage(floating);
  built.add(id);
  return id;
};

const dangling = async () =>
  (
    await runCommand([
      'images',
      '--filter',
      'dangling=true',
      '--quiet',
      '--no-trunc',
    ])
  )
    .split('\n')
    .map((line) => line.trim().replace(/^sha256:/u, ''))
    .filter(Boolean);
const short = (id: string) => id.replace(/^sha256:/u, '');

describe.skipIf(!enabled)('previous client image with real Podman', () => {
  afterAll(async () => {
    await podmanRuntime
      .untagImage(getRetainedImageReference(client))
      .catch((): undefined => undefined);
    for (const id of built) {
      await runCommand(['rmi', '--force', id]).catch(
        (): undefined => undefined,
      );
    }
  });

  test('reads the version and keeps the previous image after its tag moves', async () => {
    const previous = await build('v1.0.0');
    const identity = await podmanRuntime.inspectImage(floating);
    expect(getImageVersion(identity, floating)).toBe('v1.0.0');

    const retained = getRetainedImageReference(client);
    await podmanRuntime.tagImage(previous, retained);
    const next = await build('v2.0.0');

    expect(next).not.toBe(previous);
    expect((await podmanRuntime.inspectImage(retained)).id).toBe(previous);
    expect(await dangling()).not.toContain(short(previous));

    // Without the KindNode tag, a moved tag leaves the old image dangling.
    const unretained = await build('v3.0.0');
    await build('v4.0.0');
    expect(await dangling()).toContain(short(unretained));

    await podmanRuntime.untagImage(retained);
    expect(await podmanRuntime.imageExists(retained)).toBe(false);
    expect(await dangling()).toContain(short(previous));
  }, 120_000);
});
