import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { toQuantity } from 'ethers';

import { guardianDeployment } from '../../../source/wallet/guardianDeployment.mjs';
import { NATIVE_ACCOUNT_FACTORY } from '../../../source/wallet/eip8141NativeAccount.mjs';
import { createSentryCryptoExecutor } from '../src/crypto/sentryCryptoExecutor.ts';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import type { KeyringRuntime, NativeNevmWalletDraft } from '../src/custody/keyringRuntime.ts';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { createTestCredentialPort } from './fixtures/credential.ts';
import { createTestPrivateAuthentication } from './fixtures/privateAuthentication.ts';
import { execute } from './fixtures/sentryWorker.ts';
import { digest, INSTALLATION, nodeConnection } from './storageHelpers.ts';

const pins = [
  { chainId: 57, enabled: true, genesisHash: '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666' },
  { chainId: 5700, enabled: true, genesisHash: '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c' },
];
const config = new URL('../../../source/shared/nevmFrameNetwork.ts', import.meta.url);
// Qualify wallet Send in this test process only. No Bridge or dapp is enabled.
const hook = registerHooks({
  load(url, context, next) {
    if (url !== config.href) return next(url, context);
    const source = readFileSync(config, 'utf8');
    const declaration = 'const walletDeployments: readonly WalletDeployment[] = [];';
    assert(source.includes(declaration));
    return { shortCircuit: true, format: 'module-typescript',
      source: source.replace(declaration, 'const walletDeployments = ' + JSON.stringify(pins) + ';') };
  },
});
const { createKeyringRuntimeFactory } = await import('../src/custody/keyringRuntime.ts');
hook.deregister();

const code = new Map([
  [NATIVE_ACCOUNT_FACTORY.toLowerCase(), '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3'],
  [guardianDeployment.implementation.toLowerCase(),
    readFileSync(new URL('../../../scripts/shrincs-dev/eip8141-guardian-implementation.hex', import.meta.url), 'utf8').trim()],
]);

for (const { chainId, genesisHash } of pins) test('wallet-only NEVM SYS Send binds the HD owner and retires the review on ' + chainId, async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient network forbidden'); });
  const blockHash = '0x' + '66'.repeat(32), chain = toQuantity(chainId);
  const sent: string[] = [], jobs: string[] = [], hashes: string[] = [];
  const network = chainId === 57 ? 'syscoin-nevm' : 'syscoin-nevm-testnet';
  const symbol = chainId === 57 ? 'SYS' : 'tSYS';
  const funded = 10n ** 21n;
  let balance = funded, pending = false;
  const endpoint = chainId === 57 ? 'https://rpc.syscoin.org' : 'https://rpc.tanenbaum.io';
  function respond({ id, method, params }: { id: number; method: string; params: any[] }) {
    let result;
    if (method === 'eth_chainId') result = chain;
    else if (method === 'eth_getFrameStatus') result = { chainId: chain, genesisHash, active: true, blockHash,
      blockNumber: '0x1', frameProfile: 'eip8141', type: '0x6', frameFeeAsset: { kind: 'nativeSys' } };
    else if (method === 'eth_getBlockByNumber') result = params[0] === '0x0' ? { number: '0x0', hash: genesisHash }
      : { number: '0x1', hash: blockHash, baseFeePerGas: toQuantity(10n ** 9n) };
    else if (method === 'eth_getCode') result = code.get(params[0].toLowerCase()) ?? '0x';
    else if (method === 'eth_getTransactionCount') result = pending && params[1] === 'pending' ? '0x1' : '0x0';
    else if (method === 'eth_getBalance') result = toQuantity(balance);
    else if (method === 'eth_sendRawTransaction') { assert.equal(hashes.length, 1); sent.push(params[0]); result = hashes[0]; }
    else assert.fail(method);
    return { jsonrpc: '2.0', id, result };
  }
  const credentialPort = createTestCredentialPort();
  const sdk = await loadNativeKeyringSdk();
  const connection = nodeConnection(':memory:').connection;
  let runtime!: KeyringRuntime;
  const factory = createKeyringRuntimeFactory({
    credentialPort, isAuthenticationActive: () => false, slhExecution: null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    openStorage: () => SqliteWalletStorage.open(connection, digest, INSTALLATION, true),
    loadSdk: async () => sdk,
    connectionFetch: async (url, init) => {
      assert.equal(new URL(url).origin, endpoint);
      const calls = JSON.parse(String(init.body));
      return Response.json(Array.isArray(calls) ? calls.map(respond) : respond(calls));
    },
    runSentryCrypto: createSentryCryptoExecutor(async () => { throw Error('Expected isolated worker'); }, async (job, check) => {
      check(); jobs.push(job.type); return execute(job);
    }),
  });
  const owner = new NativeCustodyAuthority({ async open() {
    runtime = await factory.open() as KeyringRuntime;
    return runtime;
  } });
  try {
    await owner.initialize();
    await owner.importPhrase('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    await runtime.backup.confirm(await runtime.backup.fingerprint());
    await owner.refreshAuthenticatedMetadata();
    if (owner.getCatalogue()!.active.networkId !== network)
      await owner.selectNetwork(network, owner.getSnapshot().revision, owner.getCatalogue()!.revision, () => undefined);
    const host = await runtime.openConnectionHost();
    assert.equal(host.nevmFrame, undefined);
    assert(!('openNevmWallet' in host));
    const { networkId, accountId } = owner.getCatalogue()!.active;
    const address = owner.getSnapshot().account!.address;
    const payment = { recipient: '0x' + '33'.repeat(20), amount: '0.100000000000000001' };
    const draft = { networkId, accountId, address, payment };
    const current = () => undefined;
    const open = (input: NativeNevmWalletDraft, signal = new AbortController().signal) =>
      runtime.openNevmWallet!(input, signal, current, createTestPrivateAuthentication(current), hash => hashes.push(hash));
    const before = credentialPort.secretReads;
    for (const invalid of [{ ...draft, accountId: 'wrong' }, { ...draft, networkId: 'zksys' }, { ...draft, address: payment.recipient },
      ...[{ amount: '0' }, { amount: '1e3' }, { amount: '0.0000000000000000001' }, { recipient: '0x' + '00'.repeat(20) },
        { data: '0x1234' }, { token: payment.recipient }].map(fields => ({ ...draft, payment: { ...payment, ...fields } }))])
      await assert.rejects(open(invalid));
    assert.equal(credentialPort.secretReads, before);
    const prompt = new AbortController();
    credentialPort.beforeRead(async () => prompt.abort());
    await assert.rejects(open(draft, prompt.signal));
    credentialPort.beforeRead(null);
    assert.equal(jobs.length, 0);
    balance = 0n;
    const short = await open(draft);
    const fundingAddress = short.view.rows.find(r => r.label === 'Frame account')?.value;
    assert.equal(short.view.infoOnly, true);
    assert.equal(short.view.rows.find(r => r.label === 'Frame balance')?.value, '0.0 ' + symbol);
    assert(short.view.rows.find(r => r.label === 'Additional ' + symbol + ' needed')?.value.endsWith(' ' + symbol));
    await assert.rejects(short.confirm());
    balance = funded;
    pending = true;
    const waiting = await open(draft);
    assert.equal(waiting.view.infoOnly, true);
    assert.match(waiting.view.title, /pending/);
    await assert.rejects(waiting.confirm());
    pending = false;
    const lifetime = new AbortController();
    const cancelled = await open(draft, lifetime.signal);
    lifetime.abort();
    await assert.rejects(cancelled.confirm());
    const review = await open(draft);
    const row = (name: string) => review.view.rows.find(r => r.label === name)?.value;
    assert.match(row('Frame account')!, /^0x[0-9a-f]{40}$/i);
    assert.notEqual(row('Frame account'), address);
    assert.equal(row('Frame account'), fundingAddress);
    assert.equal(row('Genesis'), genesisHash);
    assert.equal(row('Amount'), payment.amount + ' ' + symbol);
    assert.equal(row('Recipient'), payment.recipient);
    assert(row('Maximum total') && row('Maximum network fee'));
    assert.equal(row('Requesting site'), undefined);
    assert.equal(credentialPort.secretReads, before + 5);
    assert.equal(jobs.includes('signRegtestShrincsPayment'), false);
    assert.equal(sent.length, 0);
    assert.equal(await review.confirm(), hashes[0]);
    assert.deepEqual(jobs.slice(-2), ['signRegtestShrincsPayment', 'verifyRegtestShrincsPayment']);
    assert(sent[0]!.startsWith('0x06'));
    await assert.rejects(review.confirm());
    const stale = await open(draft);
    await owner.lock();
    await assert.rejects(stale.confirm());
    assert.equal(sent.length, 1);
  } finally { await owner.dispose(); }
});
