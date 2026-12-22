import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { genesis } from './eip8141-rpc-fixture.mjs';

test('Guardian batches only adjacent reads and never retries a mismatched response or submission', async (t) => {
  // Inject the test profile only into this module instance. Production has no endpoint override.
  const fixture = new URL(
    '../../source/wallet/guardianNetwork.ts?fixture',
    import.meta.url
  );
  const registration = new URL(
    '../../source/shared/guardianNetworkConfig.ts',
    import.meta.url
  );
  const pinned = registration.href + '?fixture';
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === '../shared/guardianNetworkConfig.ts')
        return next(
          context.parentURL === fixture.href ? pinned : registration.href,
          context
        );
      if (
        context.parentURL === registration.href ||
        context.parentURL === pinned
      ) {
        assert.equal(
          name,
          './evmNetworks.ts',
          'The UI registration must stay independent of the SDK'
        );
      }
      return next(name, context);
    },
    load(url, context, next) {
      const file = next(url, context);
      return url === pinned
        ? {
            ...file,
            source: file.source + `\ngenesisByChain[5757] = "${genesis}";`,
          }
        : file;
    },
  });
  t.after(() => hooks.deregister());
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    const input = JSON.parse(init.body);
    calls.push({ url, input });
    const reply = (row) => ({ jsonrpc: '2.0', id: row.id, result: row.method });
    return Response.json(
      Array.isArray(input)
        ? input.map(reply).reverse()
        : { ...reply(input), id: -1 }
    );
  });
  assert.equal(
    (await import(registration.href)).guardianNetworkConfig(),
    undefined
  );
  assert.equal(
    (await import('../../source/wallet/guardianNetwork.ts')).guardianNetwork(),
    undefined
  );
  const config = (await import(pinned)).guardianNetworkConfig();
  assert.deepEqual(config, { genesis, url: 'https://rpc-zk.syscoin.org' });
  const { request } = (await import(fixture.href)).guardianNetwork();
  assert.equal(calls.length, 0);
  const methods = ['eth_chainId', 'eth_getCode'];
  assert.deepEqual(
    await Promise.all(methods.map((method) => request(method, []))),
    methods
  );
  await assert.rejects(request('eth_chainId', []));
  await assert.rejects(request('eth_sendRawTransaction', ['0x00']));
  assert.deepEqual(
    calls.map(({ input }) =>
      Array.isArray(input) ? input.length : input.method
    ),
    [2, 'eth_chainId', 'eth_sendRawTransaction']
  );
  assert.deepEqual([...new Set(calls.map((call) => call.url))], [config.url]);
});
