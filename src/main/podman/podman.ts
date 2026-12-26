import {
  type ChildProcess,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import * as readline from 'node:readline';
import type Node from '../../common/node';
import { NodeStatus, getContainerName, getImageTag } from '../../common/node';
import type { DockerExecution as PodmanExecution } from '../../common/nodeSpec';
import logger from '../logger';
import { assignPortsToNode } from '../ports';
import { getNodePackageByServiceNodeId } from '../state/nodePackages';
import {
  getNode as getStoredNode,
  updateNode as storeUpdateNode,
} from '../state/nodes';

import {
  assertContainerReference,
  assertPort,
  formatCommandForDisplay,
  splitTrustedArgs,
} from '../../common/commandArgs';
import {
  type ConfigTranslationMap,
  type ConfigValuesMap,
  buildCliArgs,
  buildEnvArgs,
} from '../../common/nodeConfig';
import { catchUpContainerEvents, onContainerEvent } from '../containerEvents';
import { CHANNELS, send } from '../messenger.js';
import { isLinux } from '../platform';
import { killChildProcess } from '../processExit';
import { parsePodmanLogMetadata } from '../util/nodeLogUtils';
import { redactCommand } from '../util/redact';
import { getKindNodeMachine } from './machine';
import {
  assertVolumePath,
  getManagedStorageUserNamespace,
} from './managedStorageUserNamespace';
import * as metricsPolling from './metricsPolling';
import {
  LOCAL_BIND_ADDRESS,
  NETWORK_POLICY_LABEL,
  NETWORK_POLICY_VERSION,
  type PrivateNetwork,
  applyPrivateNetworkConfig,
  getNetworkArgs,
  getPrivateNetworkForNode,
  getPrivateNetworkName,
} from './networkPolicy';
import {
  getPodmanCli,
  execPromise as podmanExecPromise,
} from './podman-desktop/podman-cli';
import { getPodmanEnvWithPath } from './podman-env-path';
import startPodman, { onStartUp } from './start';

const EVENT_WATCH_RETRY_MS = 5000;
let podmanWatchProcess: ChildProcess | undefined;
let eventWatchRetry: ReturnType<typeof setTimeout> | undefined;
let isShuttingDown = false;
let isPollingMetrics = false;
let shouldCatchUpEvents = false;

const retryPodmanEventWatch = () => {
  if (isShuttingDown || eventWatchRetry) return;
  eventWatchRetry = setTimeout(() => {
    eventWatchRetry = undefined;
    ensurePodmanEventWatch();
  }, EVENT_WATCH_RETRY_MS);
};

const ensurePodmanEventWatch = () => {
  watchPodmanEvents().catch((error) => {
    logger.error(error);
    retryPodmanEventWatch();
  });
};

/**
 * Runs podman with an argument array and no shell, so paths and values are
 * passed literally. Sets the env PATH so an installed podman is found.
 * @param args arguments after `podman`
 * @returns stdout (trimmed); rejects with stdout and stderr on failure
 */
export const runCommand = async (args: string[], log?: boolean) => {
  const display = formatCommandForDisplay('podman', args);
  if (log) {
    logger.info(`Running ${redactCommand(display)}`);
  }
  const data = await podmanExecPromise(getPodmanCli(), args, {
    shell: false,
  });
  if (log) {
    logger.info(`${redactCommand(display)} data: ${JSON.stringify(data)}`);
  }
  return data;
};

/**
 * Streams `podman events` to watch for things like crashes.
 * Safe to call multiple times as it only creates a single watch process
 */
const watchPodmanEvents = async () => {
  logger.info('Starting podmanWatchProcess');

  // Keep the process registered until close so two streams cannot overlap.
  if (isShuttingDown || podmanWatchProcess) return;
  clearTimeout(eventWatchRetry);
  eventWatchRetry = undefined;
  const spawnOptions: SpawnOptions = {
    stdio: [null, 'pipe', 'pipe'],
    detached: false,
    shell: false,
    env: getPodmanEnvWithPath(),
  };
  const childProcess = spawn(
    getPodmanCli(),
    ['events', '--format', '{{json .}}'],
    spawnOptions,
  );
  podmanWatchProcess = childProcess;
  if (!podmanWatchProcess.stdout) {
    throw new Error('Podman watch events stdout stream is undefined.');
  }
  const rl = readline.createInterface({
    input: podmanWatchProcess.stdout,
  });

  rl.on('line', (log: string) => {
    console.log('podmanWatchProcess event::::::', log);
    /**
     * {"Name":"hyperledger/besu:latest",
     *    "Status":"pull","Time":"2023-03-07T11:24:33.736404783-08:00","Type":"image",
     *      "Attributes":{"podId":""}}
              {
              "ID":"1fb9cc9d810b1481cd0e4a380f1b47a4f3ff1b3771a069f3a382e0f90bfc6bb4",
              "Image":"hyperledger/besu:latest",
              "Name":"besu",
              "Status":"start",
              "Time":"2023-03-07T11:26:30.597007105-08:00",
              "Type":"container",
              "Attributes":{
                  "org.label-schema.build-date":"2023-02-17T08:07Z",
                  "org.label-schema.description":"Enterprise Ethereum client",
                  "org.label-schema.name":"Besu",
                  "org.label-schema.schema-version":"1.0",
                  "org.label-schema.url":"https://besu.hyperledger.org/",
                  "org.label-schema.vcs-ref":"79c1a97f",
                  "org.label-schema.vcs-url":"https://github.com/hyperledger/besu.git",
                  "org.label-schema.vendor":"Hyperledger",
                  "org.label-schema.version":"23.1.0",
                  "org.opencontainers.image.ref.name":"ubuntu",
                  "org.opencontainers.image.version":"20.04",
                  "podId":""
              }
        }
     */
    // a die without a stop or kill is a crash
    try {
      const podmanEvent = JSON.parse(log);
      if (podmanEvent.Status === 'died' && podmanEvent.Type === 'container') {
        logger.info('Podman container die event');
        onContainerEvent(podmanEvent.ID, 'died');
      } else if (
        podmanEvent.Status === 'start' &&
        podmanEvent.Type === 'container'
      ) {
        logger.info('Podman container start event');
        onContainerEvent(podmanEvent.ID, 'start');
      }
    } catch (err) {
      logger.error(`Error parsing podman event log ${log}`, err);
    }
  });

  podmanWatchProcess.stderr?.on('data', (data) => {
    logger.error('podmanWatchProcess::stderr::error:: ', data);
  });

  podmanWatchProcess.on('error', (data) => {
    logger.error('podmanWatchProcess::on::error:: ', data);
  });
  podmanWatchProcess.on('disconnect', () => {
    logger.info('podmanWatchProcess::disconnect::');
  });
  if (shouldCatchUpEvents) {
    shouldCatchUpEvents = false;
    childProcess.once('spawn', () => {
      catchUpContainerEvents(async (id) => {
        const details = await getContainerDetails([id]);
        if (typeof details?.State?.Running !== 'boolean') {
          throw new Error('Podman did not report a container state.');
        }
        return details.State.Running;
      }).catch((error) => logger.error(error));
    });
  }
  podmanWatchProcess.on('close', (code) => {
    // code == 0, clean exit
    // code == 1, crash
    rl.close();
    podmanWatchProcess = undefined;
    shouldCatchUpEvents = true;
    retryPodmanEventWatch();
    logger.info(`podmanWatchProcess::close:: ${code}`);
    if (code !== 0) {
      logger.error(
        `podmanWatchProcess::close:: with non-zero exit code ${code}`,
      );
      // todo: determine the error and show geth error logs to user.
    }
  });
  podmanWatchProcess.on('exit', (code, signal) => {
    // code == 0, clean exit
    // code == 1, crash
    logger.info(`podmanWatchProcess::exit:: ${code}, ${signal}`);
    if (code === 1) {
      logger.error('podmanWatchProcess::exit::error::');
    }
  });
};

// containerList: [
//   {
//     'container id': '041558a3fd96',
//     image: 'sigp/lighthouse',
//     command: '"lighthouse --networ…"',
//     created: '55 seconds ago',
//     status: 'Up 54 seconds',
//     ports: '127.0.0.1:5052->5052/tcp, 0.0.0.0:9000->9000/tcp, 0.0.0.0:9000->9000/udp, :::9000->9000/tcp, :::9000->9000/udp',
//     names: 'keen_vaughan',
//     size: '0B (virtual 196MB)'
//   }
// ]
export const getRunningContainers = async () => {
  const data = await runCommand(['ps', '--no-trunc']);
  // console.log('podman ps -s data: ', data);
  // let containers = [];
  // if (data?.containerList && Array.isArray(data.containerList)) {
  //   containers = data.containerList;
  // }
  return data;
};

export const getContainerDetails = async (containerIds: string[]) => {
  const data = await runCommand([
    'inspect',
    ...containerIds.map(assertContainerReference),
    '--format',
    '{{json .}}',
  ]);
  // console.log('getContainerDetails containerIds: ', data);
  // let details;
  // if (data?.object) {
  //  prefer-destructuring
  //   details = data?.object;
  // }
  return JSON.parse(data);
};

let sendLogsToUIProc: ChildProcess;
export const stopSendingLogsToUI = () => {
  if (sendLogsToUIProc) {
    killChildProcess(sendLogsToUIProc);
  }
};
export const sendLogsToUI = (node: Node) => {
  stopSendingLogsToUI();
  // logger.info(
  //   'sendLogsToUI getPodmanEnvWithPath(): ',
  //   getPodmanEnvWithPath().PATH,
  // );
  const spawnOptions: SpawnOptions = {
    stdio: [null, 'pipe', 'pipe'],
    detached: false,
    shell: false,
    env: getPodmanEnvWithPath(),
  };
  if (
    !Array.isArray(node.runtime.processIds) ||
    node.runtime.processIds.length < 1
  ) {
    logger.info('No logs to send if there is no container.');
    return;
  }
  const containerId = assertContainerReference(node.runtime.processIds[0]);
  const childProcess = spawn(
    getPodmanCli(),
    ['logs', '--follow', '--timestamps', '--tail', '100', containerId],
    spawnOptions,
  );
  sendLogsToUIProc = childProcess;
  // todo some containers send to stderr, some send to stdout!
  //  ex. lighthouse sends logs to stderr
  if (!sendLogsToUIProc.stderr && !sendLogsToUIProc.stdout) {
    throw new Error('Podman watch events stdout stream is undefined.');
  }
  let rlStdErr: readline.Interface;
  if (sendLogsToUIProc.stderr) {
    rlStdErr = readline.createInterface({
      input: sendLogsToUIProc.stderr,
    });
    // some nodes, such as geth, send all logs over stderr
    rlStdErr.on('line', (log: string) => {
      // logger.info(`podman log read for ${node.spec.specId}`);
      try {
        send('nodeLogs', parsePodmanLogMetadata(log, node.spec.specId));
      } catch (err) {
        logger.error(`Error parsing podman event log ${log}`, err);
        send('nodeLogs', { message: log });
      }
    });
  }
  let rlStdOut: readline.Interface;
  if (sendLogsToUIProc.stdout) {
    rlStdOut = readline.createInterface({
      input: sendLogsToUIProc.stdout,
    });
    rlStdOut.on('line', (log: string) => {
      // logger.info(`podman log read for ${node.spec.specId}`);

      // can use these logs to generate tests
      // console.log('log metadata without:', log);
      // logger.info('log metadata:', parsePodmanLogMetadata(log));
      try {
        // parse log metadata before sending to the UI
        send('nodeLogs', parsePodmanLogMetadata(log, node.spec.specId));
        // send('nodeLogs', log);
      } catch (err) {
        logger.error(`Error parsing podman event log ${log}`, err);
        send('nodeLogs', { message: log });
      }
    });
  }

  sendLogsToUIProc.on('error', (data) => {
    logger.error('podman.sendLogsToUI::error:: ', data);
  });
  sendLogsToUIProc.on('disconnect', () => {
    logger.info('podman.sendLogsToUI::disconnect::');
  });
  // todo: restart?
  sendLogsToUIProc.on('close', (code) => {
    // code == 0 or null, clean exit
    // code == 1, crash
    if (rlStdErr) {
      rlStdErr.close();
    }
    if (rlStdOut) {
      rlStdOut.close();
    }
    if (code) {
      logger.error(
        `podman.sendLogsToUI::close:: with non-zero exit code ${code}`,
      );
      // todo: determine the error and show geth error logs to user.
    }
  });
  sendLogsToUIProc.on('exit', (code, signal) => {
    // code == 0  or null, clean exit
    // code == 1, crash
    if (code) {
      logger.error(`podman.sendLogsToUI::exit::error:: ${code}, ${signal}`);
    }
  });
};

/**
 * Starts Podman (and its VM on macOS and Windows) if it is installed.
 * Resolves true once containers can be inspected and started.
 */
export const prepareContainerRuntime = async (): Promise<boolean> => {
  logger.info('podman.prepareContainerRuntime() called');
  try {
    await onStartUp();
    return await isPodmanRunning();
  } catch (err) {
    logger.error(err);
    logger.info('Unable to start Podman. Podman may not be installed.');
    return false;
  }
};

/** Watches container events and polls container metrics. */
export const startMonitoring = (isRuntimeReady: boolean) => {
  if (isRuntimeReady) ensurePodmanEventWatch();
  if (!isPollingMetrics) {
    isPollingMetrics = true;
    metricsPolling.initialize();
  }
};

export const stopPodmanNode = async (node: Node) => {
  // todo: could try stopping container by name using node spec
  let isRemoved = false;
  try {
    const containerName = getContainerName(node);
    await runCommand(['stop', containerName]);
    logger.info(`stopPodmanNode container stopped by name ${containerName}`);
    isRemoved = true;
  } catch (err) {
    // todo: returns an error?
    logger.info('No containers to stop by name.');
  }
  if (isRemoved) {
    return true;
  }

  // If the container can't be stopped by name, try to stop it by
  // the containerId. Should only occur if the user alters name in a terminal.
  let containerIds;
  if (
    Array.isArray(node.runtime.processIds) &&
    node.runtime.processIds.length > 0
  ) {
    containerIds = node.runtime.processIds;
    await runCommand(['stop', assertContainerReference(containerIds[0])]);
  } else {
    throw new Error('Unable to stop the node. No containerIds found.');
    // marked as stopped?
  }

  return containerIds;
};

export const removePodmanNode = async (node: Node) => {
  const containerName = getContainerName(node);
  logger.info(`removePodmanNode node ${containerName}`);
  let isRemoved = false;
  // (stop &) remove possible previous podman container for this node
  try {
    await stopPodmanNode(node);
  } catch (err) {
    logger.error(err);
    logger.info('Error in stopping podman node. Continuing remove node.');
  }
  try {
    await runCommand(['container', 'rm', containerName]);
    logger.info(`removePodmanNode container removed by name ${containerName}`);
    isRemoved = true;
  } catch (err) {
    // todo: returns an error when the container is running
    logger.info('No containers to remove by name.');
  }
  if (isRemoved) {
    return true;
  }
  // If the container can't be stopped by name, try to stop it by
  // the containerId. Should only occur if the user alters name in a terminal.
  if (
    Array.isArray(node.runtime.processIds) &&
    node.runtime.processIds.length > 0
  ) {
    const containerIds = node.runtime.processIds;
    await runCommand([
      'container',
      'rm',
      assertContainerReference(containerIds[0]),
    ]);
    logger.info(`removePodmanNode container removed ${containerIds[0]}`);
    isRemoved = true;
  } else {
    logger.info('Unable to remove podman containers. No containerIds found.');
  }

  return isRemoved;
};

/**
 * Port publishing follows the network policy in ./networkPolicy: peer ports
 * on all interfaces, application ports on 127.0.0.1, and no Engine API port
 * when the clients share a private network.
 */
const createPodmanPortArgs = (
  configTranslation: ConfigTranslationMap,
  configValuesMap: ConfigValuesMap | undefined,
  options: { publishEnginePort: boolean },
): string[] => {
  const {
    p2pPorts,
    p2pPortsUdp,
    p2pPortsTcp,
    enginePort,
    httpPort,
    webSocketsPort,
    quicPortUdp = undefined,
    quicPort = undefined,
    gRpcPort,
  } = configTranslation;
  const {
    p2pPorts: configP2pPorts,
    p2pPortsUdp: configP2pPortsUdp,
    p2pPortsTcp: configP2pPortsTcp,
    enginePort: configEnginePort,
    httpPort: configHttpPort,
    webSocketsPort: configWsPort,
    quicPortUdp: configQuicPortUdp,
    quicPort: configQuicPort,
    gRpcPort: configGRpcPort,
  } = configValuesMap || {};
  const result: string[] = [];
  const publish = (
    value: unknown,
    protocol?: 'tcp' | 'udp',
    exposure: 'public' | 'local' = 'public',
  ) => {
    const port = assertPort(value);
    const hostAddress = exposure === 'local' ? `${LOCAL_BIND_ADDRESS}:` : '';
    result.push(
      '-p',
      `${hostAddress}${port}:${port}${protocol ? `/${protocol}` : ''}`,
    );
  };

  // Handle p2p ports
  if (configP2pPortsUdp || p2pPortsUdp || configP2pPortsTcp || p2pPortsTcp) {
    const p2pUdpValue = configP2pPortsUdp || p2pPortsUdp?.defaultValue;
    const p2pTcpValue = configP2pPortsTcp || p2pPortsTcp?.defaultValue;

    if (p2pTcpValue) publish(p2pTcpValue, 'tcp');
    if (p2pUdpValue) publish(p2pUdpValue, 'udp');
  } else if (configP2pPorts || p2pPorts) {
    const p2pValue = configP2pPorts || p2pPorts?.defaultValue;
    if (p2pValue) {
      publish(p2pValue, 'tcp');
      publish(p2pValue, 'udp');
    }
  }

  // Handle http port
  const restPortValue = configHttpPort || httpPort?.defaultValue;
  if (restPortValue) publish(restPortValue, undefined, 'local');

  // Handle ws port if it exists
  const wsPortValue = configWsPort || webSocketsPort?.defaultValue;
  if (wsPortValue) publish(wsPortValue, undefined, 'local');

  // Handle engine port if it exists
  const enginePortValue = configEnginePort || enginePort?.defaultValue;
  if (enginePortValue && options.publishEnginePort) {
    publish(enginePortValue, undefined, 'local');
  }

  // Handle quic port if it exists (only lighthouse)
  const quicPortUdpValue = configQuicPortUdp || quicPortUdp?.defaultValue;
  if (quicPortUdpValue) publish(quicPortUdpValue, 'udp');

  const quicPortValue = configQuicPort || quicPort?.defaultValue;
  if (quicPortValue) publish(quicPortValue);

  // Handle grpc port
  const gRpcPortValue = configGRpcPort || gRpcPort?.defaultValue;
  if (gRpcPortValue) publish(gRpcPortValue);

  return result;
};

/**
 * Bundled specs may ask for the host user's IDs with `$(id -u):$(id -g)`.
 * Nothing runs a shell any more, so substitute the values here.
 */
const expandSpecUserIds = (input: string | undefined) => {
  if (!input) return input;
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  return input
    .replaceAll('$(id -u)', String(uid))
    .replaceAll('$(id -g)', String(gid));
};

/** Ports, extra podman flags and volume mounts shared by run and init. */
const createContainerInputArgs = (
  node: Node,
  network: PrivateNetwork | undefined,
): string[] => {
  const { specId, execution, configTranslation } = node.spec;
  const { input } = execution as PodmanExecution;
  if (!input?.docker) return [];

  const args: string[] = [];
  if (configTranslation) {
    args.push(
      ...createPodmanPortArgs(configTranslation, node.config.configValuesMap, {
        publishEnginePort: !network,
      }),
    );
  }
  args.push(...splitTrustedArgs(expandSpecUserIds(input.docker.raw)));

  const podmanVolumePath = input.docker.containerVolumePath;
  if (podmanVolumePath) {
    args.push(...getManagedStorageUserNamespace(node));
    const volumePath = assertVolumePath(node.runtime.dataDir);
    // SELinux fix: ":z" post-fix tells podman to mark the volume as shared
    // not required for all Linux distros, but for simplicity we include
    // cannot set this on Mac (and probably windows)
    const volumePostFix = isLinux() ? ':z' : '';
    // We really do not want to have conditionals for specific nodes, however,
    //  this is justified as we iterate quickly for funding and prove NN works
    const volumes =
      specId === 'hubble'
        ? [
            `${volumePath}/hub:${podmanVolumePath}/.hub${volumePostFix}`,
            `${volumePath}/rocks:${podmanVolumePath}/.rocks${volumePostFix}`,
          ]
        : [`${volumePath}:${podmanVolumePath}${volumePostFix}`];
    args.unshift(...volumes.flatMap((volume) => ['-v', volume]));
  }
  return args;
};

const getImageNameWithTag = (node: Node) => {
  const { imageName } = node.spec.execution as PodmanExecution;
  const imageTag = getImageTag(node);
  // if imageTag is empty, the tag is already included in the imageName (backwards compatibility)
  return imageTag !== '' ? `${imageName}:${imageTag}` : imageName;
};

/** The private network the node joins, from its package (if any). */
export const getNodePrivateNetwork = (node: Node) =>
  getPrivateNetworkForNode(
    node,
    getNodePackageByServiceNodeId(node.id),
    getStoredNode,
  );

/** Arguments after `podman` that start the node's long-running container. */
export const createRunArgs = (
  node: Node,
  network: PrivateNetwork | undefined = getNodePrivateNetwork(node),
): string[] => {
  const { input } = node.spec.execution as PodmanExecution;
  const containerInputArgs = createContainerInputArgs(node, network);
  const configValuesMap = applyPrivateNetworkConfig(node, network);

  // Exclude keys with initCommandConfig=true
  let initCommandConfigKeys: string[] = [];
  if (node?.spec?.configTranslation !== undefined) {
    initCommandConfigKeys = Object.keys(node?.spec?.configTranslation).filter(
      (configKey) => {
        const configTranslation = node?.spec?.configTranslation?.[configKey];
        return configTranslation?.initCommandConfig === true;
      },
    );
  }

  // Special case: "chainId" takes priority over "network"
  // chainId is disambiguous and allows a client like Nethermind) to
  // easily work for many chains and testnets. network="mainnet" is very ambiguous.
  // Only exclude node specification includes chainId
  const excludeConfigKeys = [
    'dataDir',
    'serviceVersion',
    'envInput',
    ...initCommandConfigKeys,
  ];
  if (configValuesMap.chainId && node.spec.configTranslation?.chainId) {
    excludeConfigKeys.push('network');
  }

  const nodeArgs = [
    ...splitTrustedArgs(input?.docker?.forcedRawNodeInput),
    ...buildCliArgs({
      configValuesMap,
      configTranslationMap: node.spec.configTranslation,
      excludeConfigKeys,
    }),
  ];
  const envArgs = [
    ...buildCliArgs({
      configValuesMap,
      configTranslationMap: node.spec.configTranslation,
      excludeConfigKeys,
      isBuildingEnvInput: true,
    }),
    ...buildEnvArgs(configValuesMap.envInput),
  ];

  // -q quiets podman logs (pulling new image logs) so we can parse the containerId
  return [
    'run',
    '-q',
    '-d',
    ...envArgs,
    '--name',
    getContainerName(node),
    ...getNetworkArgs(network),
    ...containerInputArgs,
    '--label',
    `${NETWORK_POLICY_LABEL}=${NETWORK_POLICY_VERSION}`,
    getImageNameWithTag(node),
    ...nodeArgs,
  ];
};

/** Arguments after `podman` for the spec's one-time init container. */
export const createInitArgs = (node: Node): string[] => {
  const { input } = node.spec.execution as PodmanExecution;
  const containerInputArgs = createContainerInputArgs(
    node,
    getNodePrivateNetwork(node),
  );

  // Exclude keys without initCommandConfig=true
  let nonInitCommandConfigKeys: string[] = [];
  if (node?.spec?.configTranslation !== undefined) {
    nonInitCommandConfigKeys = Object.keys(
      node?.spec?.configTranslation,
    ).filter((configKey) => {
      const configTranslation = node?.spec?.configTranslation?.[configKey];
      return configTranslation?.initCommandConfig !== true;
    });
  }
  const nodeArgs = [
    ...splitTrustedArgs(input?.docker?.initNodeCommand),
    ...buildCliArgs({
      configValuesMap: node.config.configValuesMap,
      configTranslationMap: node.spec.configTranslation,
      excludeConfigKeys: [
        'dataDir',
        'serviceVersion',
        ...nonInitCommandConfigKeys,
      ],
    }),
  ];

  // -q quiets podman logs (pulling new image logs) so we can parse the containerId
  // -d is not used here as this should be short-lived and we want to be blocked
  //  so that we know when to start the node
  return [
    'run',
    '-q',
    '--name',
    getContainerName(node),
    ...containerInputArgs,
    getImageNameWithTag(node),
    ...nodeArgs,
  ];
};

/** The run command as a copyable shell command, for people to read. */
export const createRunCommandForDisplay = (node: Node): string =>
  formatCommandForDisplay('podman', createRunArgs(node));

/**
 * Runs the spec's one-time init command if it hasn't completed yet. The stage
 * is only recorded after the command succeeds, so a failed or interrupted
 * initialization runs again on the next start instead of being skipped.
 */
const runInitCommandStage = async (node: Node): Promise<Node> => {
  const { input } = node.spec.execution as PodmanExecution;
  if (
    !input?.docker?.initNodeCommand ||
    node.runtime?.initialized === true ||
    node.runtime?.initCommandCompleted === true
  ) {
    return node;
  }
  try {
    const initData = await runCommand(createInitArgs(node));
    logger.info(`Init node command results: ${initData}`);
  } catch (err) {
    logger.error(`Error: Init node command error: ${err}`);
    throw new Error(
      `Initialization failed and will be retried on the next start. ${err instanceof Error ? err.message : err}`,
      { cause: err },
    );
  } finally {
    logger.info('Removing container used for init node command');
    try {
      await removePodmanNode(node);
    } catch (err) {
      logger.info('Continuing start node.');
    }
  }
  const initializedNode = {
    ...node,
    runtime: { ...node.runtime, initCommandCompleted: true },
  };
  storeUpdateNode(initializedNode);
  return initializedNode;
};

/** Assigns ports once, then marks one-time setup as complete. */
const runOneTimeSetup = (node: Node): Node => {
  if (node.runtime?.initialized === true) return node;
  let updatedNode = node;
  if (updatedNode.runtime.portsAssigned !== true) {
    updatedNode = assignPortsToNode({
      ...updatedNode,
      runtime: { ...updatedNode.runtime },
    });
    updatedNode.runtime.portsAssigned = true;
    storeUpdateNode(updatedNode);
  }
  updatedNode.runtime.initialized = true;
  storeUpdateNode(updatedNode);
  return updatedNode;
};

const PACKAGE_NETWORK_LABEL = 'io.kindnode.package';

type ListedNetwork = {
  id: string;
  name: string;
  labels?: Record<string, string>;
};

const getOwnedPrivateNetwork = async (packageId: string) => {
  const name = getPrivateNetworkName(packageId);
  const result: unknown = JSON.parse(
    await runCommand(['network', 'ls', '--format', 'json']),
  );
  if (!Array.isArray(result)) {
    throw new Error('Could not read Podman’s networks.');
  }
  const network: ListedNetwork | undefined = result.find(
    (candidate) => candidate?.name === name,
  );
  if (
    network &&
    (!network.id || network.labels?.[PACKAGE_NETWORK_LABEL] !== packageId)
  ) {
    throw new Error(
      `Podman network "${name}" is not owned by this node package.`,
    );
  }
  return network;
};

/** Creates a labelled network, or reuses one owned by this package. */
export const ensurePrivateNetwork = async (network: PrivateNetwork) => {
  if (await getOwnedPrivateNetwork(network.packageId)) return;

  try {
    await runCommand([
      'network',
      'create',
      '--label',
      `${PACKAGE_NETWORK_LABEL}=${network.packageId}`,
      network.name,
    ]);
  } catch (error) {
    // Another start may have created it in the meantime.
    if (!(await getOwnedPrivateNetwork(network.packageId))) throw error;
  }
};

/** Removes only the network that still has this package's ownership label. */
export const removePrivateNetwork = async (packageId: string) => {
  const network = await getOwnedPrivateNetwork(packageId);
  if (network) await runCommand(['network', 'rm', network.id]);
};

/**
 * Sets the node.status to updating if there is a new container
 * @param node
 * @returns the processIds to run the node (ex. containerId)
 */
export const startPodmanNode = async (node: Node): Promise<string[]> => {
  // Ensure a podman machine is running (Mac and Win)
  await startPodman();
  // Ensure podman events are being watched
  ensurePodmanEventWatch();

  // Node status is starting.. Set node as updating here
  node.status = NodeStatus.updating;
  storeUpdateNode(node);

  // We must include the version tag for container registries without 'latest' tag
  const imageNameWithTag = getImageNameWithTag(node);

  // todo: only set as updating if there is a new image, otherwise updating
  // will "flash" to the user quickly here
  await runCommand(['pull', imageNameWithTag]);

  // Set node as starting here
  node.status = NodeStatus.starting;
  storeUpdateNode(node);

  // todo: custom setup: ex. use network specific data directory?
  // todo: check if there is a stopped container?

  // (stop &) remove possible previous podman container for this node
  try {
    await removePodmanNode(node);
  } catch (err) {
    logger.info('Continuing start node.');
  }

  const updatedNode = runOneTimeSetup(await runInitCommandStage(node));

  const network = getNodePrivateNetwork(updatedNode);
  if (network) await ensurePrivateNetwork(network);
  const runData = await runCommand(createRunArgs(updatedNode, network));
  // todoo: get containerId by container name?
  const containerId = runData;
  return [containerId];
};

export const isPodmanInstalled = async () => {
  let bIsPodmanInstalled;
  try {
    await runCommand(['--version']);
    // ex. infoResult = "podman version 4.6.2"
    // const infoResult = await runCommand('-v');
    // console.log('podman infoResult: ', infoResult);
    bIsPodmanInstalled = true;
  } catch (err) {
    // podman not installed
    logger.error(err);
    bIsPodmanInstalled = false;
  }
  return bIsPodmanInstalled;
};

/**
 * Returns true if the podman machine is `running` on Mac or Win
 * Returns true on Linux if podman is installed
 */
export const isPodmanRunning = async () => {
  if (isLinux() && (await isPodmanInstalled())) {
    return true;
  }

  // A virtual machine or "podman machine" is required for non-linux OS's
  const nnMachine = await getKindNodeMachine();
  const bIsPodmanRunning = nnMachine?.Running === true;
  // if (!bIsPodmanRunning) {
  //   logger.info(`Podman isn't running`);
  // }
  return bIsPodmanRunning;
};

/**
 * Returns true if the podman machine is starting (Mac or Win)
 * Returns true on Linux if podman is installed?
 */
export const isPodmanStarting = async () => {
  // todo: add linux support
  const nnMachine = await getKindNodeMachine();
  const bIsPodmanStarting = nnMachine?.Starting === true;
  return bIsPodmanStarting;
};

export const openPodmanModal = async () => {
  send(CHANNELS.openPodmanModal);
};

// todoo
// setTimeout(() => {
//   isPodmanRunning();
// }, 5000);

export const onExit = () => {
  isShuttingDown = true;
  clearTimeout(eventWatchRetry);
  metricsPolling.onExit();
  if (podmanWatchProcess) {
    killChildProcess(podmanWatchProcess);
  }
  stopSendingLogsToUI();
};
