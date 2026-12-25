import { describe, expect, it } from 'vitest';
import { REDACTED, redactText, redactValue } from '../../main/util/redact';

describe('log redaction', () => {
  it.each([
    [
      'podman run -e PLEX_CLAIM=claim-abc123 image',
      `podman run -e PLEX_CLAIM=${REDACTED} image`,
    ],
    [
      '--l1-rpc-url https://mainnet.infura.io/v3/0123456789abcdef0123456789abcdef',
      `--l1-rpc-url https://mainnet.infura.io/v3/${REDACTED}`,
    ],
    [
      'connecting to https://alice:hunter2@rpc.example.com/path',
      `connecting to https://${REDACTED}@rpc.example.com/path`,
    ],
    [
      'GET https://rpc.example.com/?apikey=s3cret&x=1',
      `GET https://rpc.example.com/?apikey=${REDACTED}&x=${REDACTED}`,
    ],
    ['--api-key s3cret --http', `--api-key ${REDACTED} --http`],
    ['API_TOKEN="a b c" next', `API_TOKEN=${REDACTED} next`],
    [
      '{"password": "pw", "user": "me"}',
      `{"password": "${REDACTED}", "user": "me"}`,
    ],
  ])('hides secrets in %s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    'podman run -p 127.0.0.1:8545:8545 --authrpc.addr 0.0.0.0 docker.io/ethereum/client-go:stable',
    'http://host.containers.internal:8551',
    'https://github.com/containers/podman/releases/download/v5.4.0/podman-installer-macos-arm64.pkg',
    'Container 4f3c2b1a died',
  ])('keeps ordinary text: %s', (input) => {
    expect(redactText(input)).toBe(input);
  });

  it('hides sensitive keys in objects and keeps errors readable', () => {
    const value = redactValue({
      configValuesMap: {
        httpPort: '8545',
        apiKey: 'k',
        l1RpcUrl: 'https://eth.example.com/v2/abcdefghijklmnopqrstuvwxyz012345',
      },
      error: new Error('failed https://u:p@host/x'),
    }) as { configValuesMap: unknown; error: Error };
    expect(value.configValuesMap).toEqual({
      httpPort: '8545',
      apiKey: REDACTED,
      l1RpcUrl: `https://eth.example.com/v2/${REDACTED}`,
    });
    expect(value.error).toBeInstanceOf(Error);
    expect(value.error.message).toBe(`failed https://${REDACTED}@host/x`);
  });
});
