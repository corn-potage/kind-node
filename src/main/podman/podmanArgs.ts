import { LOCAL_BIND_ADDRESS } from '../containers/networkPolicy';
import type {
  ContainerDetails,
  ContainerPort,
  ContainerSpec,
} from '../containers/runtime';

/** Converts container specs to Podman arguments and reads Podman output. */

/** `-p` values. Local ports bind to 127.0.0.1 only. */
export const toPortArgs = (ports: ContainerPort[]) =>
  ports.flatMap(({ port, protocol, local, omitProtocol }) => {
    const prefix = local ? `${LOCAL_BIND_ADDRESS}:` : '';
    const suffix = omitProtocol ? '' : `/${protocol}`;
    return ['-p', `${prefix}${port}:${port}${suffix}`];
  });

/**
 * Arguments after `podman` for a container spec. `-q` quiets image pull
 * output so a detached run prints only the container ID.
 */
export const toPodmanRunArgs = (
  spec: ContainerSpec,
  localOnly = false,
): string[] => [
  'run',
  '-q',
  ...(spec.detached ? ['-d'] : []),
  ...spec.env.flatMap((entry) => ['-e', entry]),
  '--name',
  spec.name,
  ...(spec.network
    ? [
        '--network',
        spec.network.name,
        ...(spec.network.alias ? ['--network-alias', spec.network.alias] : []),
      ]
    : []),
  ...spec.volumes.flatMap(({ source, target, options }) => [
    '-v',
    `${source}:${target}${options ? `:${options}` : ''}`,
  ]),
  ...toPortArgs(spec.ports),
  ...spec.engineArgs,
  ...(localOnly ? ['--pull=never'] : []),
  ...spec.userNamespaceArgs,
  ...Object.entries(spec.labels).flatMap(([key, value]) => [
    '--label',
    `${key}=${value}`,
  ]),
  spec.image,
  ...spec.command,
];

export const stringRecord = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
};

/** Reads the fields KindNode uses from `podman inspect` output. */
export const parseContainerDetails = (raw: unknown): ContainerDetails => {
  const value = (Array.isArray(raw) ? raw[0] : raw) as Record<string, any>;
  if (typeof value?.State?.Running !== 'boolean') {
    throw new Error('Podman did not report a container state.');
  }
  const mounts: unknown = value.Mounts;
  // Storage checks rely on the mounts, so unreadable mounts are an error.
  if (mounts !== null && mounts !== undefined && !Array.isArray(mounts)) {
    throw new Error('Could not read Podman’s container mounts.');
  }
  return {
    id: String(value.Id ?? value.ID ?? ''),
    running: value.State.Running,
    oomKilled:
      typeof value.State.OOMKilled === 'boolean'
        ? value.State.OOMKilled
        : undefined,
    exitCode:
      typeof value.State.ExitCode === 'number'
        ? value.State.ExitCode
        : undefined,
    imageId: typeof value.Image === 'string' ? value.Image : undefined,
    image:
      typeof value.ImageName === 'string'
        ? value.ImageName
        : typeof value.Config?.Image === 'string'
          ? value.Config.Image
          : undefined,
    labels: stringRecord(value.Config?.Labels),
    command: Array.isArray(value.Config?.Cmd)
      ? value.Config.Cmd.filter((arg: unknown) => typeof arg === 'string')
      : undefined,
    mounts: Array.isArray(mounts)
      ? mounts.map((mount) => ({
          type: typeof mount?.Type === 'string' ? mount.Type : '',
          source: typeof mount?.Source === 'string' ? mount.Source : '',
          destination:
            typeof mount?.Destination === 'string' ? mount.Destination : '',
        }))
      : [],
  };
};
