import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import spec from '../../common/NodeSpecs/nethermind/nethermind-v1.0.0.json';
import type Node from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import {
  discoverImage,
  stageCandidate,
} from '../../main/containers/imageDiscovery';
import {
  getCheckForControllerUpdate,
  stageOfferedImage,
} from '../../main/nodeLibraryManager';
const m = vi.hoisted(() => ({
  getNode: vi.fn(),
  updateNode: vi.fn(),
  pullImage: vi.fn(),
  inspectImage: vi.fn(),
  imageExists: vi.fn(),
}));
vi.mock('../../main/containers/runtime', () => ({
  getContainerRuntime: () => m,
}));
vi.mock('../../main/state/nodes', () => m);
vi.mock('../../main/state/nodeLibrary', () => ({}));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
const image = 'docker.io/nethermind/nethermind';
const old = 'a'.repeat(64);
const id = `sha256:${'b'.repeat(64)}`;
const manifest = JSON.stringify({ config: { digest: id } });
const digest = `sha256:${createHash('sha256').update(manifest).digest('hex')}`;
const fetcher = vi.fn();
const bundled = spec as NodeSpecification;
const client = () =>
  ({
    id: 'client',
    spec: structuredClone(spec),
    config: { configValuesMap: {} },
    runtime: { image: { reference: `${image}:latest`, id: old } },
  }) as unknown as Node;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetcher);
  m.imageExists.mockResolvedValue(true);
  m.getNode.mockReturnValue(client());
});
afterEach(() => vi.unstubAllGlobals());
test('checks a floating tag even with the same bundled spec and downloads only after approval', async () => {
  fetcher.mockResolvedValueOnce(new Response(manifest));
  expect(await getCheckForControllerUpdate('client')).toEqual(spec);
  expect(m.updateNode).toHaveBeenCalledWith(
    expect.objectContaining({ updateAvailable: true }),
  );
  expect(m.pullImage).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(new Response(manifest));
  const approve = vi.fn();
  await getCheckForControllerUpdate('client', approve);
  expect(approve).toHaveBeenCalledWith({ id, reference: `${image}@${digest}` });
  m.inspectImage.mockResolvedValue({ id: id.slice(7) });
  const reference = `${image}@${digest}`;
  await stageOfferedImage('client', { reference, id });
  await expect(stageOfferedImage('client', { reference, id })).rejects.toThrow(
    'Check for updates',
  );
  expect(m.pullImage).toHaveBeenCalledWith(reference);
  m.inspectImage.mockResolvedValue({ id: old });
  await expect(stageCandidate({ reference, id })).rejects.toThrow('identity');
});
test('anonymous multi-arch check selects Linux on the right architecture and ignores token redirects', async () => {
  fetcher
    .mockResolvedValueOnce(
      new Response('', {
        status: 401,
        headers: {
          'www-authenticate': 'Bearer realm="https://invalid.example"',
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ token: 'anonymous' }))
    .mockResolvedValueOnce(
      Response.json({
        manifests: [
          {
            platform: { os: 'linux', architecture: 'arm64' },
            digest: 'invalid',
          },
          { platform: { os: 'linux', architecture: 'amd64' }, digest },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(manifest));
  expect(await discoverImage(client(), bundled, 'x64')).toEqual({
    reference: `${image}@${digest}`,
    id,
  });
  expect(fetcher.mock.calls[1][0]).toMatch(
    /^https:\/\/auth\.docker\.io\/token/u,
  );
  expect(fetcher.mock.calls[3][0]).toContain(digest);
});
test('unchanged image IDs work with or without a digest prefix', async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({ config: { digest: `sha256:${old}` } }),
  );
  expect(await getCheckForControllerUpdate('client')).toBeUndefined();
  expect(m.updateNode).not.toHaveBeenCalled();
});
test('offline or corrupt discovery never changes the running client or reports success', async () => {
  fetcher.mockRejectedValueOnce(new Error('offline'));
  await expect(getCheckForControllerUpdate('client')).rejects.toThrow(
    'offline',
  );
  fetcher.mockResolvedValueOnce(Response.json({ config: { digest: 'bad' } }));
  await expect(getCheckForControllerUpdate('client')).rejects.toThrow('digest');
  expect(m.updateNode).not.toHaveBeenCalled();
  expect(m.pullImage).not.toHaveBeenCalled();
});
test('does not query a saved custom repository or explicit version tag', async () => {
  const custom = client();
  Object.assign(custom.spec.execution, { imageName: 'example.invalid/client' });
  await discoverImage(custom, bundled);
  const pinned = client();
  pinned.config.configValuesMap.serviceVersion = 'v1.2.3';
  await discoverImage(pinned, bundled);
  expect(fetcher).not.toHaveBeenCalled();
});

test('a tag change between the offer and approval requires a new check', async () => {
  fetcher
    .mockResolvedValueOnce(new Response(manifest))
    .mockResolvedValueOnce(
      Response.json({ config: { digest: `sha256:${'c'.repeat(64)}` } }),
    );
  await getCheckForControllerUpdate('client');
  const approve = vi.fn();
  await expect(getCheckForControllerUpdate('client', approve)).rejects.toThrow(
    'available image changed',
  );
  expect(approve).not.toHaveBeenCalled();
  expect(m.pullImage).not.toHaveBeenCalled();
});

test('a stale badge cannot authorize a moved image even on repeated attempts', async () => {
  const node = client();
  node.updateAvailable = true;
  m.getNode.mockReturnValue(node);
  fetcher
    .mockResolvedValueOnce(new Response(manifest))
    .mockImplementation(async () =>
      Response.json({ config: { digest: `sha256:${'c'.repeat(64)}` } }),
    );
  await getCheckForControllerUpdate('client');
  const approve = vi.fn();
  for (let i = 0; i < 2; i++)
    await expect(
      getCheckForControllerUpdate('client', approve),
    ).rejects.toThrow('changed');
  expect(m.updateNode).toHaveBeenCalledWith(
    expect.objectContaining({ updateAvailable: false }),
  );
  expect(approve).not.toHaveBeenCalled();
  await getCheckForControllerUpdate('client');
  await getCheckForControllerUpdate('client', approve);
  expect(approve).toHaveBeenCalledOnce();
});
test('a bundled spec upgrade supersedes a prior floating offer', async () => {
  const node = client();
  m.getNode.mockReturnValue(node);
  fetcher.mockResolvedValueOnce(new Response(manifest));
  await getCheckForControllerUpdate('client');
  node.spec.version = '0.0.1';
  const approve = vi.fn();
  expect(await getCheckForControllerUpdate('client', approve)).toEqual(spec);
  expect(approve).not.toHaveBeenCalled();
});

test('a stopped client checks the staged image and can discover a later one', async () => {
  const node = client();
  const specVersion = node.spec.version;
  node.runtime.upgrade = {
    from: { specVersion },
    to: { specVersion, id, reference: `${image}:latest` },
    startedAtMs: 1,
    ran: false,
  };
  m.getNode.mockReturnValue(node);
  fetcher.mockResolvedValueOnce(new Response(manifest));
  expect(await getCheckForControllerUpdate('client')).toBeUndefined();
  expect(m.imageExists).toHaveBeenCalledWith(id);
  fetcher.mockResolvedValueOnce(
    Response.json({ config: { digest: `sha256:${'c'.repeat(64)}` } }),
  );
  expect(await getCheckForControllerUpdate('client')).toEqual(spec);
  node.runtime.upgrade.to.reference = 'different:latest';
  fetcher.mockResolvedValueOnce(new Response(manifest));
  expect(await getCheckForControllerUpdate('client')).toEqual(spec);
  expect(m.imageExists).toHaveBeenLastCalledWith(old);
});

test('a persisted badge without an in-memory offer must be refreshed after restart', async () => {
  const node = client();
  node.updateAvailable = true;
  m.getNode.mockReturnValue(node);
  fetcher.mockImplementation(async () => new Response(manifest));
  const approve = vi.fn();
  await expect(
    getCheckForControllerUpdate('reopened', approve),
  ).rejects.toThrow('Check for updates');
  expect(approve).not.toHaveBeenCalled();
  expect(m.updateNode).toHaveBeenCalledWith(
    expect.objectContaining({ updateAvailable: false }),
  );
  await getCheckForControllerUpdate('reopened');
  await getCheckForControllerUpdate('reopened', approve);
  expect(approve).toHaveBeenCalledOnce();
});
