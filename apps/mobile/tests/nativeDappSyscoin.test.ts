import assert from 'node:assert/strict';
import { paymentP2MRKeyCommitment, paymentP2MRRoot, sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';
import test from 'node:test';
import { createNativeDappSyscoinHost } from '../src/custody/dappSyscoin.ts';
import { getUtxoNetwork } from '../src/core/utxoNetworks.ts';
import { parseUtxoPublicIdentifier } from '../src/core/utxoIdentifier.ts';
import { normalizeDappSyscoinRead } from '../../../source/shared/dappSyscoinReads.ts';
import { UTXO_SUMMARY_OBSERVATION } from '../../../source/shared/utxoDetailFreshness.ts';
import { metadata, XPUB } from './publicWatchFixtures.ts';
import type { NativeConnectionAccount } from '../src/connections/host.ts';

const network = getUtxoNetwork('syscoin'), identifier = parseUtxoPublicIdentifier(XPUB, network);
const account: NativeConnectionAccount = { id: 'hd:57:0', index: 0, type: 'HDAccount', xpub: identifier.identifier, address: identifier.address, label: 'Syscoin account' };
function fixture(fault?: 'genesis' | 'owner' | 'redirect', paymentActive?: boolean) {
  let valid = true;
  const calls: string[] = [], publicCalls: unknown[] = [];
  const check = () => { if (!valid) throw new Error('CONTEXT_CHANGED'); };
  const host = createNativeDappSyscoinHost({
    source: { getSnapshot: () => ({ phase: 'ready', revision: 1, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin', address: account.address }, error: null }),
      getCatalogue: () => ({ revision: 1, active: { networkId: 'syscoin', accountId: account.id }, accounts: [], networks: [], utxoNetworks: [network] }) },
    async readPublic(method, owner, change, signal, guard) { guard(); assert.equal(signal.aborted, false); publicCalls.push({ method, owner, change }); return 'public-value'; },
    async fetch(url) {
      calls.push(url); const route = new URL(url).pathname;
      if (fault === 'owner') valid = false;
      let result: unknown;
      if (route === '/api/v2/' || route === '/api/v2') {
        const status = metadata(network);
        result = paymentActive === undefined ? status : { ...status, backend: { ...status.backend, blocks: 123, bestBlockHash: 'ab'.repeat(32),
          p2mr: { genesisHash: fault === 'genesis' ? 'ff'.repeat(32) : network.genesisHash, nextBlockHeight: 124,
            preparationActive: paymentActive, shrincsPaymentActive: paymentActive, paymentSignatureSuite: 'shrincs-sha256-v1' } } };
      }
      else if (route === '/api/v2/block-index/0') result = { blockHash: fault === 'genesis' ? network.genesisHash.slice(0, 32) + 'ff'.repeat(16) : network.genesisHash };
      else if (route.startsWith('/api/v2/block-index/')) result = { blockHash: 'ab'.repeat(32) };
      else if (route.startsWith('/api/v2/xpub/')) result = { txs: 1, unconfirmedTxs: 0, totalPages: 1, transactions: [{ txid: 'cd'.repeat(32), addressValueIn: '0', addressValueOut: '1', localAcknowledgedInputs: { backend: 'private' }, [UTXO_SUMMARY_OBSERVATION]: 'local' }] };
      else throw new Error('Unexpected path');
      const response = Response.json(result);
      Object.defineProperty(response, 'url', { value: fault === 'redirect' ? url + '/elsewhere' : url });
      return response;
    },
  });
  return { host, check, calls, publicCalls };
}
test('public read admission retains the canonical stable address/key and real narrow SDK method boundary', async () => {
  const f = fixture(), signal = new AbortController().signal;
  assert.equal(f.host.anchor(account.xpub), account.address);
  assert.equal(await f.host.read(normalizeDappSyscoinRead('sys_getPublicKey', []), account, signal, f.check), account.xpub);
  assert.equal(await f.host.read(normalizeDappSyscoinRead('sys_getBip32Path', [{ isChangeAddress: true }]), account, signal, f.check), 'public-value');
  assert.deepEqual(f.publicCalls, [{ method: 'getBip32Path', owner: { accountId: account.id, xpub: account.xpub }, change: true }]);
  assert.deepEqual(f.calls, []);
});
test('public history reuses account-relative shared history and drops local provenance after full-genesis observation', async () => {
  const f = fixture();
  const result = await f.host.read(normalizeDappSyscoinRead('sys_getTransactions', []), account, new AbortController().signal, f.check);
  assert.deepEqual(result, [{ txid: 'cd'.repeat(32), addressValueIn: '0', addressValueOut: '1' }]);
  assert.equal(f.calls.filter(url => url.includes('/xpub/')).length, 1);
  assert(f.calls.every(url => url.startsWith(network.endpoint)));
});
for (const fault of ['genesis', 'owner'] as const) test(`history refuses ${fault} changes even when a CAIP prefix would still match`, async () => {
  const f = fixture(fault);
  await assert.rejects(f.host.read(normalizeDappSyscoinRead('sys_getTransactions', []), account, new AbortController().signal, f.check));
  assert.equal(f.calls.filter(url => url.includes('/xpub/')).length, 0);
});

test('both Syscoin account reads expose only the registered ordinary payment commitment', async () => {
  const publicKey = '202122232425262728292a2b2c2d2e2f017bd5a63a0ec4689a6e7ab02a58182b070d7368ea55b5e417bf875eab1a7900';
  const address = sentryP2MRAddress(paymentP2MRRoot(network.genesisHash, publicKey), 'sys');
  const paymentCommitment = paymentP2MRKeyCommitment(network.genesisHash, publicKey);
  const owner = { ...account, type: 'Imported' as const, address, xpub: address, paymentCommitment };
  const f = fixture(), signal = new AbortController().signal;
  for (const method of ['sys_getAccount', 'wallet_getAccount']) {
    const result = await f.host.read(normalizeDappSyscoinRead(method, []), owner, signal, f.check);
    assert.deepEqual(result, { id: owner.index, label: owner.label, address, xpub: address, paymentCommitment, paymentSignatureSuite: 'shrincs-sha256-v1' });
  }
});

test('native provider publishes a payment address only on the live matching registered network', async () => {
  const address = sentryP2MRAddress(paymentP2MRRoot(network.genesisHash, 'aa'.repeat(48)), 'sys');
  const status = fixture(undefined, true), signal = new AbortController().signal;
  await status.host.assertPaymentPublication!(address, signal, status.check);
  assert.deepEqual(status.calls.map(url => new URL(url).pathname), ['/api/v2/', '/api/v2/block-index/123']);
  for (const f of [fixture(undefined, false), fixture('genesis', true), fixture('owner', true), fixture('redirect', true), fixture()])
    await assert.rejects(f.host.assertPaymentPublication!(address, signal, f.check));
  const wrongNetwork = fixture(undefined, true);
  await assert.rejects(wrongNetwork.host.assertPaymentPublication!('tsys1zq', signal, wrongNetwork.check));
  assert.deepEqual(wrongNetwork.calls, []);
});
