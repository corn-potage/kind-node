import { createHash } from 'node:crypto';
import type Node from '../../common/node';
import { getImageTag } from '../../common/node';
import type { DockerExecution, NodeSpecification } from '../../common/nodeSpec';
import { recordedImage } from './containerSpec';
import { getContainerRuntime } from './runtime';

const accept = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const normalize = (id: string) => id.replace(/^sha256:/u, '');
export type ImageCandidate = { reference: string; id: string };

const body = async (response: Response) => {
  if (!response.ok || !response.body)
    throw new Error('Registry request failed.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Registry response too large.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

// Only the bundled repository and its fixed anonymous token service may be
// contacted. Never follow redirects or a registry-supplied authentication URL.
export const discoverImage = async (
  node: Node,
  bundled: NodeSpecification | undefined,
  arch: string = process.arch,
): Promise<ImageCandidate | undefined> => {
  const installed = recordedImage(node);
  const image = (bundled?.execution as DockerExecution | undefined)?.imageName;
  const tag = getImageTag(node);
  if (
    !installed ||
    !image ||
    image !== (node.spec.execution as DockerExecution).imageName ||
    !['eth-l1', 'eth-l1-beacon'].includes(bundled.rpcTranslation) ||
    !['latest', 'stable', 'multiarch-latest', 'latest-modern'].includes(tag) ||
    installed.reference !== `${image}:${tag}`
  )
    return;
  const [host, ...parts] = image.split('/');
  const repo = parts.join('/');
  const registry = host === 'docker.io' ? 'registry-1.docker.io' : host;
  if (!['registry-1.docker.io', 'ghcr.io', 'gcr.io'].includes(registry)) return;
  const signal = AbortSignal.timeout(15000);
  const request = (url: string, headers: Record<string, string>) =>
    fetch(url, { headers, signal, redirect: 'error', credentials: 'omit' });
  const headers: Record<string, string> = { Accept: accept };
  const manifest = async (ref: string) => {
    const url = `https://${registry}/v2/${repo}/manifests/${ref}`;
    let response = await request(url, headers);
    if (response.status === 401 && !headers.Authorization) {
      await response.body?.cancel();
      const endpoint =
        host === 'docker.io'
          ? 'https://auth.docker.io/token'
          : host === 'ghcr.io'
            ? 'https://ghcr.io/token'
            : 'https://gcr.io/v2/token';
      const params = new URLSearchParams({
        service: host === 'docker.io' ? 'registry.docker.io' : host,
        scope: `repository:${repo}:pull`,
      });
      const auth = JSON.parse(
        (await body(await request(`${endpoint}?${params}`, {}))).toString(),
      );
      const token = auth.token ?? auth.access_token;
      if (typeof token !== 'string' || !token)
        throw new Error('Registry authorization failed.');
      headers.Authorization = `Bearer ${token}`;
      response = await request(url, headers);
    }
    const bytes = await body(response);
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    if (ref !== tag && ref !== digest)
      throw new Error('Registry manifest changed.');
    return { digest, data: JSON.parse(bytes.toString()) };
  };
  let result = await manifest(tag);
  if (Array.isArray(result.data.manifests)) {
    const platform = result.data.manifests.find(
      (item: { platform?: { os: string; architecture: string } }) =>
        item.platform?.os === 'linux' &&
        item.platform.architecture === (arch === 'x64' ? 'amd64' : arch),
    );
    if (!digestPattern.test(platform?.digest))
      throw new Error('No compatible Linux image.');
    result = await manifest(platform.digest);
  }
  const id = result.data.config?.digest;
  if (typeof id !== 'string' || !digestPattern.test(id))
    throw new Error('Invalid image configuration digest.');
  if (normalize(installed.id) === normalize(id)) return;
  return { reference: `${image}@${result.digest}`, id };
};

// Pull by immutable manifest digest and confirm the config ID before any stop.
export const stageCandidate = async (candidate: ImageCandidate) => {
  const runtime = getContainerRuntime();
  await runtime.pullImage(candidate.reference);
  const identity = await runtime.inspectImage(candidate.reference);
  if (normalize(identity.id) !== normalize(candidate.id))
    throw new Error('Unexpected client image identity.');
  return identity;
};
