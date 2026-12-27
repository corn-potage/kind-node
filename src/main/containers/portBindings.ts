import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { assertPort } from '../../common/commandArgs';
import type Node from '../../common/node';
import {
  LOCAL_BIND_ADDRESS,
  LOCAL_PORT_KEYS,
  PUBLIC_PORT_KEYS,
} from './networkPolicy';
import type { ContainerPort } from './runtime';

type Protocol = 'tcp' | 'udp';
type Binding = {
  key: string;
  port: number;
  protocols: Protocol[];
  local: boolean;
};
export const portBindings = (node: Node, publishEngine: boolean) => {
  const bindings: Binding[] = [];
  const values = node.config.configValuesMap;
  const port = (key: string) =>
    values[key] || node.spec.configTranslation?.[key]?.defaultValue;
  for (const key of [...PUBLIC_PORT_KEYS, ...LOCAL_PORT_KEYS]) {
    const value = port(key);
    if (!value || (key === 'enginePort' && !publishEngine)) continue;
    if (key === 'p2pPorts' && (port('p2pPortsTcp') || port('p2pPortsUdp')))
      continue;
    const local = LOCAL_PORT_KEYS.some((k) => k === key);
    const protocols: Protocol[] =
      key === 'p2pPorts'
        ? ['tcp', 'udp']
        : key.endsWith('Udp') || key === 'quicPort'
          ? ['udp']
          : ['tcp'];
    bindings.push({ key, port: Number(assertPort(value)), protocols, local });
  }
  return bindings;
};

/** The bindings in the engine-neutral form a container spec uses. */
export const containerPorts = (
  node: Node,
  publishEngine: boolean,
): ContainerPort[] =>
  portBindings(node, publishEngine).flatMap(({ key, port, protocols, local }) =>
    protocols.map((protocol) => ({
      port,
      protocol,
      local,
      // Local ports and Farcaster's gRPC port have always used the default.
      omitProtocol: local || key === 'gRpcPort',
    })),
  );

export const canBind = (port: number, protocol: Protocol, local: boolean) =>
  new Promise<boolean>((resolve, reject) => {
    const host = local ? LOCAL_BIND_ADDRESS : '0.0.0.0';
    const failed = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') resolve(false);
      else reject(err);
    };
    if (protocol === 'udp') {
      const socket = createSocket('udp4');
      socket.once('error', (err) => {
        socket.close();
        failed(err);
      });
      socket.bind(port, host, () => socket.close(() => resolve(true)));
    } else {
      const server = createServer();
      server.once('error', failed);
      server.listen({ port, host, exclusive: true }, () =>
        server.close(() => resolve(true)),
      );
    }
  });

export const allocatePorts = async (
  node: Node,
  publishEngine: boolean,
  reserved: Binding[],
  probe = canBind,
  conflict?: number,
) => {
  const values = { ...node.config.configValuesMap };
  const used = new Set(
    reserved.flatMap((b) => b.protocols.map((p) => `${p}:${b.port}`)),
  );
  for (const { key, port, protocols, local } of portBindings(
    node,
    publishEngine,
  )) {
    let assigned = false;
    for (
      let candidate = port;
      candidate <= Math.min(65535, port + 256);
      candidate++
    ) {
      if (
        candidate === conflict ||
        protocols.some((p) => used.has(`${p}:${candidate}`))
      )
        continue;
      if (
        !(
          await Promise.all(protocols.map((p) => probe(candidate, p, local)))
        ).every(Boolean)
      )
        continue;
      for (const p of protocols) used.add(`${p}:${candidate}`);
      values[key] = String(candidate);
      assigned = true;
      break;
    }
    if (!assigned)
      throw new Error(
        `No free port for ${key} near ${port}. Choose another port in settings.`,
      );
  }
  return { ...node, config: { ...node.config, configValuesMap: values } };
};
