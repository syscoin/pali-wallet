import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { id, Interface, keccak256, ZeroAddress, toBeHex, toQuantity } from 'ethers';

import type { DappGrant } from '../../../source/shared/dappTypes.ts';
import { createDappSigningApproval } from '../../../source/wallet/dappSigningApproval.ts';
import { guardianDeployment } from '../../../source/wallet/guardianDeployment.mjs';
import { NATIVE_ACCOUNT_FACTORY } from '../../../source/wallet/eip8141NativeAccount.mjs';
import type { NevmFrameMethod } from '../src/connections/nevmFrames.ts';
import { createSentryCryptoExecutor } from '../src/crypto/sentryCryptoExecutor.ts';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import type { KeyringRuntime } from '../src/custody/keyringRuntime.ts';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { createTestCredentialPort } from './fixtures/credential.ts';
import { createTestPrivateAuthentication } from './fixtures/privateAuthentication.ts';
import { execute } from './fixtures/sentryWorker.ts';
import { digest, INSTALLATION, nodeConnection } from './storageHelpers.ts';

const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const origin = 'https://bridge.invalid', vault = '0x' + '22'.repeat(20), relay = '0x' + '33'.repeat(20);
const vaultImpl = '0x' + '44'.repeat(20), relayImpl = '0x' + '55'.repeat(20);
const genesisHash = '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666', blockHash = '0x' + '66'.repeat(32);
const pins = {
  genesisHash, origin, vault, relay, chainId: 57, enabled: true,
  vaultCodeHash: keccak256('0x6001'), relayCodeHash: keccak256('0x6002'),
  vaultImplementationHash: keccak256('0x6003'), relayImplementationHash: keccak256('0x6004'),
};

// Test-only module load. Neither a site nor an RPC can supply activation pins.
const config = new URL('../../../source/shared/nevmFrameNetwork.ts', import.meta.url);
const hook = registerHooks({
  load(url, context, next) {
    if (url !== config.href) return next(url, context);
    const source = readFileSync(config, 'utf8');
    const declaration = 'const deployments: readonly Deployment[] = [];';
    // The public SDK cannot yet produce a SHRINCS receiving address. Simulate
    // an eligible deployment in this one test and check the exact 0xc4 address below.
    const payments = 'const hasShrincsPayments = supportsFramePayments();';
    assert(source.includes(declaration) && source.includes(payments));
    return { shortCircuit: true, format: 'module-typescript',
      source: source.replace(declaration, 'const deployments = [' + JSON.stringify(pins) + '];')
        .replace('const walletDeployments: readonly WalletDeployment[] = [];', 'const walletDeployments = [' + JSON.stringify({ chainId:57, genesisHash, enabled:true }) + '];')
        .replace(payments, 'const hasShrincsPayments = true;') };
  },
});
const { createKeyringRuntimeFactory } = await import('../src/custody/keyringRuntime.ts');
hook.deregister();

const code = new Map([
  [vault, '0x6001'], [relay, '0x6002'], [vaultImpl, '0x6003'], [relayImpl, '0x6004'],
  [NATIVE_ACCOUNT_FACTORY.toLowerCase(), '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3'],
  [guardianDeployment.implementation.toLowerCase(),
    readFileSync(new URL('../../../scripts/shrincs-dev/eip8141-guardian-implementation.hex', import.meta.url), 'utf8').trim()],
]);
const view = new Map([
  ['frameDepositsOnly()', 1n], ['paused()', 0n], ['SYSAssetGuid()', 123456n],
  ['trustedRelayerContract()', BigInt(relay)], ['syscoinVaultManager()', BigInt(vault)],
] as const);
const selectors = new Map([...view].map(([name, value]) => [id(name).slice(0, 10), toBeHex(value, 32)]));

test('NEVM mobile HD review signs a Frame deposit once and retires a second preview on lock', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient network forbidden'); });
  let sentHash: string | undefined;
  let header = { number: '0x1', hash: blockHash, baseFeePerGas: toQuantity(10n ** 9n) };
  const sent: string[] = [], jobs: string[] = [];
  function respond({ id, method, params }: { id: number; method: string; params: any[] }) {
    let result;
    if (method === 'eth_chainId') result = '0x39';
    else if (method === 'eth_getFrameStatus') result = { chainId: '0x39', genesisHash, active: true, blockHash: header.hash,
      blockNumber: header.number, frameProfile: 'eip8141', type: '0x6', frameFeeAsset: { kind: 'nativeSys' } };
    else if (method === 'eth_getBlockByNumber') result = params[0] === '0x0' ? { number: '0x0', hash: genesisHash }
      : header;
    else if (method === 'eth_getCode') result = code.get(params[0].toLowerCase()) ?? '0x';
    else if (method === 'eth_getTransactionCount') result = '0x0';
    else if (method === 'eth_getBalance') result = toQuantity(10n ** 21n);
    else if (method === 'eth_getStorageAt') result = toBeHex(BigInt(params[0] === vault ? vaultImpl : relayImpl), 32);
    else if (method === 'eth_call') result = selectors.get(params[0].data);
    else if (method === 'eth_sendRawTransaction') { assert.ok(sentHash); sent.push(params[0]); result = sentHash; }
    else assert.fail(method);
    assert(result);
    return { jsonrpc: '2.0', id, result };
  }
  const credentialPort = createTestCredentialPort();
  const sdk = await loadNativeKeyringSdk();
  const connection = nodeConnection(':memory:').connection;
  let runtime!: KeyringRuntime;
  const storage = new Map<string, string>();
  const factory = createKeyringRuntimeFactory({
    nevmHistory: {
      async read(key) { return storage.get(key) ?? null; },
      async write(key, value) { storage.set(key, value); },
      async lock(_key, f) { return f(); },
    },
    credentialPort, isAuthenticationActive: () => false, slhExecution: null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    openStorage: () => SqliteWalletStorage.open(connection, digest, INSTALLATION, true),
    loadSdk: async () => sdk,
    connectionFetch: async (_, init) => {
      const calls = JSON.parse(String(init.body));
      return Response.json(Array.isArray(calls) ? calls.map(respond) : respond(calls));
    },
    runSentryCrypto: createSentryCryptoExecutor(async () => { throw Error('Expected isolated worker'); }, async (job, check) => {
      check();
      jobs.push(job.type);
      return execute(job);
    }),
  });
  const owner = new NativeCustodyAuthority({ async open() {
    runtime = await factory.open() as KeyringRuntime;
    return runtime;
  } });
  try {
    await owner.initialize();
    await owner.importPhrase(phrase);
    await runtime.backup.confirm(await runtime.backup.fingerprint());
    await owner.refreshAuthenticatedMetadata();
    if (owner.getCatalogue()!.active.networkId !== 'syscoin-nevm')
      await owner.selectNetwork('syscoin-nevm', owner.getSnapshot().revision, owner.getCatalogue()!.revision, () => undefined);
    const host = await runtime.openConnectionHost();
    const { networkId, activeAccountId: accountId } = host.context();
    assert(accountId);
    const selected = host.context().accounts.find(a => a.id === accountId)!;
    const frame = host.nevmFrame;
    assert(frame);
    assert(!frame.available('https://unapproved.invalid'));
    assert(frame.available(origin));
    const grant: DappGrant = { accountId: selected.index, accountType: selected.type as DappGrant['accountType'],
      chain: 'ethereum' as DappGrant['chain'], chainId: 57, date: 1, host: origin };
    function prepare(method: NevmFrameMethod, params: unknown[], sender?: string) {
      const approval = createDappSigningApproval({
        readScope: () => ({ account: { ...selected, id: selected.index }, grant, isBitcoinBased: false,
          network: host.context().network, sessionGeneration: host.sessionGeneration() }),
        subscribe: changed => owner.subscribe(changed),
      });
      t.after(() => approval.dispose());
      const request = method === 'eth_sendTransaction' ? { method, params, sender: sender! } as const :
        method === 'eth_requestAccounts' ? { method, params: [] as [] } as const : { method, params };
      return frame!.prepare({ request, origin, accountId: accountId!, networkId, approval,
        authentication: createTestPrivateAuthentication(approval.assertCurrent),
        checkDocument: async () => approval.assertCurrent(), onBroadcast(hash) { sentHash = hash; } });
    }
    const share = await prepare('pali_getFrameAccount', []);
    const account = await share.confirm() as { sender: string; chainId: string };
    assert.notEqual(account.sender, selected.address);
    assert.deepEqual(jobs, ['deriveRegtestShrincsPayment']);
    assert.equal(sent.length, 0);
    assert(frame.supportsMessages && frame.available(origin, 'pali_signFrameMessage'));
    const message = await prepare('pali_signFrameMessage', [{ chainId: 57, purpose: 'receive',
      challenge: id('mobile receive'), expiresAt: Math.floor(Date.now()/1000) + 180 }]);
    assert.equal(message.view.rows.find(row => row.label === 'Frame account')?.value, account.sender);
    assert(!jobs.includes('signRegtestShrincsPayment'));
    const proof = await message.confirm() as { address: string; signature: string; origin: string };
    assert.equal(proof.address, account.sender);
    assert.equal(proof.origin, origin);
    assert.equal(proof.signature.length, 2 + 5777 * 2);
    assert.deepEqual(jobs.slice(-2), ['signRegtestShrincsPayment', 'verifyRegtestShrincsPayment']);
    assert.equal(sent.length, 0);
    await assert.rejects(message.confirm());
    const value = 10n ** 18n;
    const data = new Interface(['function freezeBurnP2MR(uint256,address,uint256,bytes32)'])
      .encodeFunctionData('freezeBurnP2MR', [value, ZeroAddress, 0n, '0x' + '92'.repeat(32)]);
    const tx = { action: 'deposit', chainId: account.chainId, genesisHash, from: account.sender, to: vault, data, value: toQuantity(value) };
    const pending = await prepare('pali_sendFrameTransaction', [tx]);
    assert.equal(sent.length, 0);
    assert.equal(pending.view.rows.find(row => row.label === 'Call value')?.value, '1.0 SYS');
    // Independent 0xc4 payment vector. An earlier 0xc2 leaf also has a valid sys1z prefix.
    assert.equal(pending.view.rows.find(row => row.label === 'P2MR recipient')!.value,
      'sys1z8h9rdlt4phwmge368sr0gz9swxvmcu2qu9tw6kn3uxmfhdlczl5q2w8fut');
    assert.equal(await pending.confirm(), sentHash);
    assert.equal(sent.length, 1);
    assert(sent[0]!.startsWith('0x06'));
    assert.deepEqual(jobs.slice(-2), ['signRegtestShrincsPayment', 'verifyRegtestShrincsPayment']);
    await assert.rejects(pending.confirm());
    const signatures = () => jobs.filter(job => job === 'signRegtestShrincsPayment').length;
    const signed = signatures();
    header = { number: '0x2', hash: '0x' + '67'.repeat(32), baseFeePerGas: toQuantity(1_100_000_000) };
    const retry = await prepare('pali_sendFrameTransaction', [tx]);
    assert.equal(retry.view.button, 'Resubmit');
    assert.deepEqual(retry.view.rows.find(row => row.label === 'Maximum network fee'),
      pending.view.rows.find(row => row.label === 'Maximum network fee'));
    assert.equal(await retry.confirm(), sentHash);
    assert.equal(signatures(), signed);
    assert.equal(sent[0], sent[1]);
    assert.equal(storage.size, 1);
    assert.ok(![...storage.values()][0]!.includes(sent[0]!));
    const disclosure = await prepare('eth_requestAccounts', []);
    assert.equal(await disclosure.confirm(), account.sender);
    const proposal = [{from: account.sender, chainId:'0x39', to: '0x' + '62'.repeat(20), value:'0x2', data:'0x'}];
    const ordinary = await prepare('eth_sendTransaction', proposal, account.sender);
    assert.equal(ordinary.view.rows.find(row => row.label === 'From')?.value, account.sender);
    assert.equal(sent.length, 2);
    assert.equal(ordinary.view.button, 'Replace');
    const earlierFee = ordinary.view.rows.find(row => row.label === 'Earlier maximum fee');
    assert(earlierFee);
    assert.equal(earlierFee.value, pending.view.rows.find(row => row.label === 'Maximum network fee')?.value);
    const before = signatures();
    const siteHash = await ordinary.confirm();
    assert.equal(siteHash, sentHash);
    assert.equal(storage.size, 1);
    await assert.rejects(ordinary.confirm());
    assert.equal(sent.length, 3);
    header = { number: '0x3', hash: '0x' + '68'.repeat(32), baseFeePerGas: toQuantity(1_200_000_000) };
    const same = await prepare('eth_sendTransaction', proposal, account.sender);
    assert.equal(same.view.button, 'Resubmit');
    assert(!same.view.rows.some(row => row.label === 'Earlier maximum fee'));
    assert.deepEqual(same.view.rows.find(row => row.label === 'Maximum fee'),
      ordinary.view.rows.find(row => row.label === 'Maximum fee'));
    assert.equal(await same.confirm(), siteHash);
    assert.equal(signatures(), before + 1);
    assert.equal(sent[2], sent[3]);
    assert(sent[2]!.startsWith('0x06'));
    const stale = await prepare('pali_sendFrameTransaction', [tx]);
    await owner.lock();
    await assert.rejects(stale.confirm());
    stale.close();
    assert.equal(sent.length, 4);
  } finally { await owner.dispose(); }
});
