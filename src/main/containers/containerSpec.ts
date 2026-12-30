import { totalmem } from 'node:os';
import { applyMemory } from './memory';
import { splitTrustedArgs } from '../../common/commandArgs';
import type Node from '../../common/node';
import { getContainerName, getImageTag } from '../../common/node';
import {
  type ConfigValuesMap,
  buildCliArgs,
  buildEnvArgs,
  getConfigString,
} from '../../common/nodeConfig';
import type { DockerExecution } from '../../common/nodeSpec';
import { isLinux } from '../platform';
import {
  assertVolumePath,
  getManagedStorageUserNamespace,
} from '../podman/managedStorageUserNamespace';
import {
  expandSpecUserIds,
  getClientCommandPrefix,
  getExcludedConfigKeysForNode,
  getStorageMounts,
} from './clientQuirks';
import {
  NETWORK_POLICY_LABEL,
  NETWORK_POLICY_VERSION,
  type PrivateNetwork,
  applyPrivateNetworkConfig,
  getContainerNetwork,
} from './networkPolicy';
import { containerPorts } from './portBindings';
import type { ContainerSpec } from './runtime';

/**
 * Builds the containers for a node from its stored record: the one-time
 * init container and the long-running client container. Both use the same
 * port, volume and engine flag rules, so a change to one applies to both.
 * Nothing here reads state or runs a command.
 */

const execution = (node: Node) => node.spec.execution as DockerExecution;

/** The image with its tag. Old specs include the tag in the image name. */
export const getImageReference = (node: Node) => {
  const { imageName } = execution(node);
  const imageTag = getImageTag(node);
  return imageTag !== '' ? `${imageName}:${imageTag}` : imageName;
};

// A new spec update has no target ID until staging. Otherwise reuse the
// immutable identity while the configured reference remains unchanged.
export const recordedImage = (node: Node) => {
  const { image, upgrade } = node.runtime;
  if (upgrade) {
    const { id, reference, version } = upgrade.to;
    if (!id) return;
    if (reference === getImageReference(node))
      return { id, reference, version };
  }
  if (image?.id && image.reference === getImageReference(node)) return image;
};

/**
 * The image a container runs: the retained image after going back to a
 * previous version, otherwise the spec's image and tag.
 */
export const getRunImage = (node: Node) =>
  node.runtime.pinnedImageId ?? getImageReference(node);

/** The tag that keeps a client's previous image while an update is checked. */
export const getRetainedImageReference = (node: Node) =>
  `localhost/kindnode-previous/${node.id.toLowerCase()}:previous`;

/** The spec's init command still has to run before the client starts. */
export const needsInitCommand = (node: Node) =>
  Boolean(
    execution(node).input?.docker?.initNodeCommand &&
      node.runtime.initialized !== true &&
      node.runtime.initCommandCompleted !== true,
  );

/** Ports, volumes and extra engine flags shared by run and init. */
const buildMountsAndPorts = (
  node: Node,
  network: PrivateNetwork | undefined,
): Pick<
  ContainerSpec,
  'volumes' | 'ports' | 'engineArgs' | 'userNamespaceArgs'
> => {
  const { input } = execution(node);
  if (!input?.docker) {
    return { volumes: [], ports: [], engineArgs: [], userNamespaceArgs: [] };
  }

  const containerPath = input.docker.containerVolumePath;
  // SELinux: "z" relabels the volume as shared. Not needed on every Linux
  // distribution, and macOS and Windows reject it.
  const options = isLinux() ? 'z' : undefined;
  return {
    ports: node.spec.configTranslation ? containerPorts(node, !network) : [],
    engineArgs: splitTrustedArgs(expandSpecUserIds(input.docker.raw)),
    volumes: containerPath
      ? getStorageMounts(
          node,
          assertVolumePath(node.runtime.dataDir),
          containerPath,
        ).map((mount) => ({ ...mount, options }))
      : [],
    userNamespaceArgs: containerPath
      ? getManagedStorageUserNamespace(node)
      : [],
  };
};

/** Config keys handled elsewhere than the client's command line. */
const BASE_EXCLUDED_KEYS = ['dataDir', 'serviceVersion'];

const configKeys = (node: Node, forInit: boolean) =>
  Object.entries(node.spec.configTranslation ?? {})
    .filter(
      ([, translation]) =>
        (translation?.initCommandConfig === true) === forInit,
    )
    .map(([key]) => key);

const toEnvEntries = (args: string[]) =>
  args.filter((_value, index) => index % 2 === 1);

/** The long-running client container. */
export const buildRunSpec = (
  node: Node,
  network: PrivateNetwork | undefined,
  checkpointDirectory?: string,
  image = getRunImage(node),
): ContainerSpec => {
  const { input } = execution(node);
  const configValuesMap: ConfigValuesMap = applyPrivateNetworkConfig(
    node,
    network,
  );
  const excludeConfigKeys = [
    ...BASE_EXCLUDED_KEYS,
    'memoryPolicy',
    'envInput',
    ...configKeys(node, true),
  ];
  // "chainId" is unambiguous and lets a client like Nethermind serve many
  // chains, so it takes priority over "network" where the spec has both.
  if (configValuesMap.chainId && node.spec.configTranslation?.chainId) {
    excludeConfigKeys.push('network');
  }
  excludeConfigKeys.push(
    ...getExcludedConfigKeysForNode(node.spec.specId, configValuesMap),
  );
  const translation = {
    configValuesMap,
    configTranslationMap: node.spec.configTranslation,
    excludeConfigKeys,
  };
  const spec: ContainerSpec = {
    name: getContainerName(node),
    image,
    detached: true,
    env: [
      ...toEnvEntries(
        buildCliArgs({ ...translation, isBuildingEnvInput: true }),
      ),
      ...toEnvEntries(
        buildEnvArgs(getConfigString(configValuesMap, 'envInput')),
      ),
    ],
    network: getContainerNetwork(network),
    ...buildMountsAndPorts(node, network),
    labels: { [NETWORK_POLICY_LABEL]: NETWORK_POLICY_VERSION },
    command: [
      ...splitTrustedArgs(input?.docker?.forcedRawNodeInput),
      ...getClientCommandPrefix(node),
      ...buildCliArgs(translation),
    ],
  };
  applyMemory(
    spec,
    node.spec.specId,
    getConfigString(configValuesMap, 'memoryPolicy'),
    isLinux() ? totalmem() : 0,
  );
  if (checkpointDirectory) {
    const index = spec.command.findIndex((arg) =>
      arg.startsWith('--checkpoint-sync-url='),
    );
    if (node.spec.specId !== 'teku-beacon' || index < 0)
      throw new Error('Invalid Teku checkpoint arguments.');
    spec.command[index] = '--initial-state=/kindnode-checkpoint/finalized.ssz';
    spec.volumes.push({
      source: assertVolumePath(checkpointDirectory),
      target: '/kindnode-checkpoint',
      options: isLinux() ? 'ro,z' : 'ro',
    });
  }
  return spec;
};

/**
 * The spec's one-time init container. It runs in the foreground so the
 * client starts only after it finishes, and joins no network.
 */
export const buildInitSpec = (
  node: Node,
  network: PrivateNetwork | undefined,
  image = getRunImage(node),
): ContainerSpec => {
  const { input } = execution(node);
  return {
    name: getContainerName(node),
    image,
    detached: false,
    env: [],
    ...buildMountsAndPorts(node, network),
    labels: {},
    command: [
      ...splitTrustedArgs(input?.docker?.initNodeCommand),
      ...buildCliArgs({
        configValuesMap: node.config.configValuesMap,
        configTranslationMap: node.spec.configTranslation,
        excludeConfigKeys: [
          ...BASE_EXCLUDED_KEYS,
          'memoryPolicy',
          ...configKeys(node, false),
        ],
      }),
    ],
  };
};
