import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { expect, test } from 'vitest';
import type Node from '../../common/node';
import {
  allocatePorts,
  canBind,
  containerPorts,
} from '../../main/containers/portBindings';
import { toPortArgs } from '../../main/podman/podmanArgs';

const portArgs = (node: Node, publishEngine: boolean) =>
  toPortArgs(containerPorts(node, publishEngine));

const client = (configValuesMap: Record<string, string>) =>
  ({ spec: {}, config: { configValuesMap } }) as Node;

test('probes TCP and UDP and releases sockets', async () => {
  const tcp = createServer();
  const udp = createSocket('udp4');
  try {
    tcp.listen(0, '127.0.0.1');
    await once(tcp, 'listening');
    const port = (tcp.address() as AddressInfo).port;
    udp.bind(0, '127.0.0.1');
    await once(udp, 'listening');
    expect(await canBind(port, 'tcp', true)).toBe(false);
    expect(await canBind(udp.address().port, 'udp', false)).toBe(false);
    const assigned = await allocatePorts(
      client({ httpPort: String(port) }),
      false,
      [],
    );
    const next = Number(assigned.config.configValuesMap.httpPort);
    expect(next).toBeGreaterThan(port);
    expect(await canBind(next, 'tcp', true)).toBe(true);
  } finally {
    tcp.close();
    udp.close();
  }
});
test('reserves by protocol, maps QUIC over UDP and leaves the private engine alone', async () => {
  const node = client({
    p2pPortsTcp: '9000',
    p2pPortsUdp: '9000',
    quicPort: '9000',
    enginePort: '8551',
  });
  const assigned = await allocatePorts(node, false, [], async () => true);
  expect(portArgs(assigned, false)).toEqual([
    '-p',
    '9000:9000/tcp',
    '-p',
    '9000:9000/udp',
    '-p',
    '9001:9001/udp',
  ]);
  expect(assigned.config.configValuesMap.enginePort).toBe('8551');
});
test('shared peer ports need both protocols and port search never wraps', async () => {
  const assigned = await allocatePorts(
    client({ p2pPorts: '30303' }),
    false,
    [],
    async (p, protocol) => p !== 30303 || protocol !== 'udp',
    30304,
  );
  expect(assigned.config.configValuesMap.p2pPorts).toBe('30305');
  await expect(
    allocatePorts(client({ httpPort: '65535' }), false, [], async () => false),
  ).rejects.toThrow('No free port');
});
