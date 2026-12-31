import { getNativeNetwork } from '../src/custody/networkContext.ts';
import { bridgeLogin, bridgeRecipient } from './fixtures/frameMessages.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { concat, id, Interface, keccak256, ZeroAddress, toBeHex, toQuantity } from 'ethers';

import type { CallsBundleStatus } from '../../../source/wallet/dappCallsBundles.ts';
import type { DappGrant } from '../../../source/shared/dappTypes.ts';
import { createDappSigningApproval } from '../../../source/wallet/dappSigningApproval.ts';
import { guardianDeployment } from '../../../source/wallet/guardianDeployment.mjs';
import { decodeFrameTransaction, frameTransactionId } from '../../../source/wallet/eip8141Frame.mjs';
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
const guardian = new URL('../../../source/shared/guardianNetworkConfig.ts', import.meta.url);
const zksysGenesis = id('mobile destination fixture');
const testGenesis = '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c';
const deployments = [
  { chainId: 57, genesisHash, enabled: true },
  { chainId: 5700, genesisHash: testGenesis, enabled: true },
];
const hook = registerHooks({
  load(url, context, next) {
    if (url === guardian.href) return {
      shortCircuit: true, format: 'module-typescript',
      source: readFileSync(guardian, 'utf8').replace('const genesisByChain: Readonly<Partial<Record<number, string>>> = {};',
        'const genesisByChain = {5757:"' + zksysGenesis + '"};'),
    };
    if (url !== config.href) return next(url, context);
    const source = readFileSync(config, 'utf8');
    const declaration = 'const deployments: readonly Deployment[] = [];';
    assert(source.includes(declaration));
    return { shortCircuit: true, format: 'module-typescript',
      source: source.replace(declaration, 'const deployments = [' + JSON.stringify(pins) + '];')
        .replace('const walletDeployments: readonly WalletDeployment[] = [];', 'const walletDeployments = ' + JSON.stringify(deployments) + ';') };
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

for (const fresh of [false, true]) for (const [selectedNetwork, chain] of [
  ['syscoin-nevm', 57], ['syscoin-nevm-testnet', 5700], ['zksys', 5757],
] as const) test(selectedNetwork + (fresh ? ' fresh' : ' restored') + ' mobile HD reviews atomic batches, checks receipts and retires previews on lock', async t => {
  const genesis = chain === 5700 ? testGenesis : genesisHash;
  const chainId = toQuantity(chain);
  let outcome: '0x0' | '0x1' | undefined;
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient network forbidden'); });
  let sentHash: string | undefined;
  let header = { number: '0x1', hash: blockHash, baseFeePerGas: toQuantity(10n ** 9n) };
  const sent: string[] = [], jobs: string[] = [];
  const positions = new Map<string, string>();
  let deployed: { sender: string; commitment: string } | undefined;
  const ownerValue = (selector: string) => {
    if (deployed && selector === id('ownerCommitment()').slice(0, 10)) return deployed.commitment;
    return toBeHex(deployed && selector === id('ownerRotation()').slice(0, 10) ? 1 : 0, 32);
  };
  function respond({ id, method, params }: { id: number; method: string; params: any[] }) {
    let result;
    if (method === 'eth_chainId') result = chainId;
    else if (method === 'eth_getFrameStatus') result = { chainId, genesisHash: genesis, active: true, blockHash: header.hash,
      blockNumber: header.number, frameProfile: 'eip8141', type: '0x6', frameFeeAsset: { kind: 'nativeSys' } };
    else if (method === 'eth_getBlockByNumber') result = params[0] === '0x0' ? { number: '0x0', hash: genesis }
      : { ...header, gasLimit: toQuantity(30_000_000), transactions: [sentHash] };
    else if (method === 'eth_getCode' && params[0].toLowerCase() === deployed?.sender)
      result = '0x363d3d373d3d3d363d73' + guardianDeployment.implementation.slice(2) + '5af43d82803e903d91602b57fd5bf3';
    else if (method === 'eth_getCode') result = code.get(params[0].toLowerCase()) ?? '0x';
    else if (method === 'eth_getTransactionCount') result = deployed ? '0x2' : '0x0';
    else if (method === 'eth_getBalance') result = toQuantity(10n ** 21n);
    else if (method === 'eth_getStorageAt') result = toBeHex(BigInt(params[0] === vault ? vaultImpl : relayImpl), 32);
    else if (method === 'eth_call' && params[0].to.toLowerCase() === deployed?.sender) result = ownerValue(params[0].data);
    else if (method === 'eth_call') result = selectors.get(params[0].data);
    else if (method === 'eth_getRawTransactionByHash') {
      assert.equal(params[0], sentHash);
      result = sent.at(-1);
    } else if (method === 'eth_getTransactionReceipt') {
      assert.equal(params[0], sentHash);
      const tx = decodeFrameTransaction(sent.at(-1)!);
      result = outcome ? {
        type: '0x6', transactionHash: sentHash, from: tx.sender, payer: tx.sender, to: null,
        blockNumber: header.number, blockHash: header.hash, transactionIndex: '0x0',
        gasUsed: '0x1234', status: outcome, logs: [],
        frameReceipts: tx.frames.map((_, i) => ({ status: i === tx.frames.length - 1 ? outcome : '0x1', logs: [] })),
      } : null;
    }
    else if (method === 'eth_sendRawTransaction') { assert.ok(sentHash); sent.push(params[0]); result = sentHash; }
    else assert.fail(method);
    assert(result || (method === 'eth_getTransactionReceipt' && result === null));
    return { jsonrpc: '2.0', id, result };
  }
  const credentialPort = createTestCredentialPort();
  const sdk = await loadNativeKeyringSdk();
  const connection = nodeConnection(':memory:').connection;
  let runtime!: KeyringRuntime;
  const storage = new Map<string, string>();
  let locked = false;
  const factory = createKeyringRuntimeFactory({
    guardianSlotStore: {
      async update(key, change) {
        const next = change(positions.get(key));
        if (next === undefined) return false;
        positions.set(key, next);
        return true;
      },
    },
    nevmHistory: {
      async read(key) { return storage.get(key) ?? null; },
      async write(key, value) { storage.set(key, value); },
      async lock(_key, f) {
        assert(!locked, 'Mobile shares one non-reentrant Frame journal lock');
        locked = true;
        try { return await f(); } finally { locked = false; }
      },
    },
    credentialPort, isAuthenticationActive: () => false, slhExecution: null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    openStorage: () => SqliteWalletStorage.open(connection, digest, INSTALLATION, true),
    loadSdk: async () => sdk,
    connectionFetch: async (url, init) => {
      const calls = JSON.parse(String(init.body));
      if (url === getNativeNetwork('zksys').rpcUrl) {
        const reply = (call: Parameters<typeof respond>[0]) => {
          let result;
          if (call.method === 'eth_chainId') result = toQuantity(5757);
          else if (call.method === 'eth_getBlockByNumber' && call.params[0] === '0x0') result = { number: '0x0', hash: zksysGenesis };
          else if (call.method === 'eth_getBlockByHash' || call.method === 'eth_getBlockByNumber') result = { ...header, timestamp: '0x5', gasLimit: toQuantity(30_000_000), transactions: [sentHash] };
          else if (call.method === 'eth_call') result = ownerValue(call.params[0].data);
          else if (call.method === 'eth_getStorageAt') result = '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720';
          else if (call.method === 'eth_getCode' && call.params[0].toLowerCase() === guardianDeployment.gasTank.address)
            result = readFileSync(new URL('../../../scripts/shrincs-dev/eip8141-tank-runtime.hex', import.meta.url), 'utf8').trim();
          else {
            assert(['eth_getCode', 'eth_getTransactionCount', 'eth_getBalance', 'eth_sendRawTransaction',
              'eth_getRawTransactionByHash', 'eth_getTransactionReceipt'].includes(call.method), call.method);
            return respond(call);
          }
          return { jsonrpc: '2.0', id: call.id, result };
        };
        return Response.json(Array.isArray(calls) ? calls.map(reply) : reply(calls));
      }
      assert.equal(url, getNativeNetwork(selectedNetwork).rpcUrl);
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
    if (fresh) await owner.create(12);
    else await owner.importPhrase(phrase);
    await runtime.backup.confirm(await runtime.backup.fingerprint());
    await owner.refreshAuthenticatedMetadata();
    if (owner.getCatalogue()!.active.networkId !== selectedNetwork)
      await owner.selectNetwork(selectedNetwork, owner.getSnapshot().revision, owner.getCatalogue()!.revision, () => undefined);
    const host = await runtime.openConnectionHost();
    const { networkId, activeAccountId: accountId } = host.context();
    assert(accountId);
    const selected = host.context().accounts.find(a => a.id === accountId)!;
    const frame = host.nevmFrame;
    assert(frame);
    assert(!frame.available('http://unapproved.invalid','eth_sendTransaction'));
    assert(frame.available(origin,'eth_sendTransaction'));
    const grant: DappGrant = { accountId: selected.index, accountType: selected.type as DappGrant['accountType'],
      chain: 'ethereum' as DappGrant['chain'], chainId: chain, date: 1, host: origin };
    function prepare(method: NevmFrameMethod, params: unknown[], sender?: string, receiverNetworkId?: string) {
      const approval = createDappSigningApproval({
        readScope: () => ({ account: { ...selected, id: selected.index }, grant, isBitcoinBased: false,
          network: host.context().network, sessionGeneration: host.sessionGeneration() }),
        subscribe: changed => owner.subscribe(changed),
      });
      t.after(() => approval.dispose());
      const request = method === 'eth_requestAccounts' ? { method, params: [] as [] } as const :
        { method, params, sender: sender! } as const;
      return frame!.prepare({ request, origin, accountId: accountId!, networkId, receiverNetworkId, approval,
        authentication: createTestPrivateAuthentication(approval.assertCurrent),
        checkDocument: async () => approval.assertCurrent(), onBroadcast(hash) { sentHash = hash; } });
    }
    const share = await prepare('eth_requestAccounts', []);
    const account = {sender: await share.confirm() as string, chainId};
    assert.notEqual(account.sender, selected.address);
    assert.deepEqual(jobs, ['deriveRegtestShrincsPayment', 'deriveRegtestShrincsPayment']);
    assert.equal(sent.length, 0);
    const signatures = () => jobs.filter(job => job === 'signRegtestShrincsPayment').length;
    let stale: Awaited<ReturnType<typeof prepare>> | undefined;
    if (chain === 57 && !fresh) {
      assert(frame.supportsMessages && frame.available(origin, 'personal_sign'));
      const message = await prepare('personal_sign',[bridgeLogin(origin,account.sender,57),account.sender],account.sender);
      assert.equal(message.view.rows.find(row => row.label === 'Frame account')?.value, account.sender);
      assert(!jobs.includes('signRegtestShrincsPayment'));
      const proof=await message.confirm();
      assert(typeof proof==='string' && proof.endsWith('6492'.repeat(16)) && proof.length===12674);
      assert.deepEqual(jobs.slice(-2), ['signRegtestShrincsPayment', 'verifyRegtestShrincsPayment']);
      assert.equal(sent.length, 0);
      await assert.rejects(message.confirm());

      assert.deepEqual(frame.receiverNetworks?.(origin).map(entry => entry.id), ['zksys']);
      assert(!frame.available(origin, 'eth_sendTransaction', 'zksys'));
      assert(!frame.available(origin, 'personal_sign', 'zksys'));
      assert(!frame.available(origin, 'eth_signTypedData_v4', 'syscoin-nevm-testnet'));
      const destination = await prepare('eth_requestAccounts', [], undefined, 'zksys');
      const recipient = await destination.confirm() as string;
      assert.notEqual(recipient, account.sender);
      const recipientData = bridgeRecipient(origin, recipient, 5757, zksysGenesis);
      recipientData.message.sourceChainId = '57';
      recipientData.message.sourceAccount = account.sender;
      const receiver = await prepare('eth_signTypedData_v4', [recipient, JSON.stringify(recipientData)], recipient, 'zksys');
      const confirmation = await receiver.confirm();
      assert(typeof confirmation === 'string' && confirmation.endsWith('6492'.repeat(16)));
      assert.equal(host.context().networkId, networkId);
      assert.equal(host.context().activeAccountId, accountId);
      assert.equal(sent.length, 0);
      const value = 10n ** 18n;
      const data = new Interface(['function freezeBurnP2MR(uint256,address,uint256,bytes32)'])
        .encodeFunctionData('freezeBurnP2MR', [value, ZeroAddress, 0n, '0x' + '92'.repeat(32)]);
      const tx = { chainId: account.chainId, from: account.sender, to: vault, data, value: toQuantity(value) };
      const pending = await prepare('eth_sendTransaction', [tx], account.sender);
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
      const signed = signatures();
      header = { number: '0x2', hash: '0x' + '67'.repeat(32), baseFeePerGas: toQuantity(1_100_000_000) };
      const retry = await prepare('eth_sendTransaction', [tx], account.sender);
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
      stale = await prepare('eth_sendTransaction', [tx], account.sender);
    }
    assert(frame.available(origin, 'wallet_sendCalls'));
    assert(!frame.available(origin, 'wallet_sendCalls', 'zksys'));
    const scope = { origin, sender: account.sender, networkId, accountId, check() {} };
    assert(await frame.batchEligible!(scope));
    await assert.rejects(frame.batchEligible!({ ...scope, accountId: 'hd:60:9' }));
    await assert.rejects(frame.batchEligible!({ ...scope, networkId: chain === 5757 ? 'syscoin-nevm' : 'zksys' }));
    const batchId = '0x' + '71'.repeat(32);
    const calls = [
      { to: '0x' + '62'.repeat(20), value: '0x2', data: '0x' },
      { to: '0x' + '63'.repeat(20), value: '0x3', data: '0x' },
      { to: '0x' + '64'.repeat(20), value: '0x0', data: new Interface(['function transfer(address,uint256)'])
          .encodeFunctionData('transfer', ['0x' + '65'.repeat(20), 10]) },
    ];
    const batchParams = [{ version: '2.0.0', chainId: account.chainId, from: account.sender,
      atomicRequired: true, id: batchId, calls }];
    const prior = signatures(), sentBefore = sent.length;
    const batch = await prepare('wallet_sendCalls', batchParams, account.sender);
    assert.equal(await batch.confirm(), batchId);
    await assert.rejects(batch.confirm());
    assert.equal(sent.length, sentBefore + 1);
    assert.equal(signatures(), prior + 1);
    const decoded = decodeFrameTransaction(sent.at(-1)!);
    assert.equal(decoded.chainId, BigInt(chain));
    assert.equal(frameTransactionId(decoded), sentHash);
    assert.notEqual(sentHash, batchId);
    assert.equal(decoded.frames.length, 7);
    assert.equal((decoded.frames[0]!.data.length - 2) / 2, 64 + 48 + 5777);
    assert.deepEqual(decoded.frames.slice(-4).map(frame => frame.flags), [0, 4, 4, 0]);
    assert.deepEqual(decoded.frames.slice(-3).map(frame => frame.target), [calls[0]!.to, calls[1]!.to, null]);
    assert.equal(decoded.frames.at(-1)!.data, concat(['0x4e9b1d08', calls[2]!.to, calls[2]!.data!]));
    assert.deepEqual(decoded.frames.slice(-3).map(frame => frame.value), [2n, 3n, 0n]);
    const lookup = { ...scope, id: batchId };
    assert.equal((await frame.readBatchStatus!(lookup))?.status, 100);
    assert.equal(await frame.readBatchStatus!({ ...lookup, origin: 'https://else.invalid' }), undefined);
    await assert.rejects(prepare('wallet_sendCalls', batchParams, account.sender), { code: 5720 });
    for (const status of ['0x1', '0x0'] as const) {
      outcome = status;
      const settled: CallsBundleStatus | undefined = await frame.readBatchStatus!(lookup);
      assert.equal(settled?.status, status === '0x1' ? 200 : 500);
      assert.equal(settled?.receipts?.[0]?.transactionHash, sentHash);
      assert.equal(settled?.receipts?.[0]?.status, status);
    }
    outcome = undefined;
    if (fresh) {
      deployed = { sender: account.sender.toLowerCase(), commitment: '0x' + decoded.frames[3]!.data.slice(-64) };
      const nextId = '0xabcd';
      const successor = [{ ...batchParams[0], id: nextId }];
      const next = await prepare('wallet_sendCalls', successor, account.sender);
      assert(next.view.rows.some(row => row.value === 'Compact · 548 bytes'));
      assert.equal(await next.confirm(), nextId);
      const tx = decodeFrameTransaction(sent.at(-1)!);
      assert.equal((tx.frames[0]!.data.length - 2) / 2, 64 + 48 + 548);
      assert.equal(jobs.filter(job => job === 'signGuardianFrame').length, 1);
      outcome = '0x1';
      assert.equal((await frame.readBatchStatus!({ ...scope, id: nextId }))?.status, 200);
      outcome = undefined;
    }
    const staleBatch = await prepare('wallet_sendCalls', [{ ...batchParams[0], id: undefined }], account.sender);
    await owner.lock();
    if (stale) {
      await assert.rejects(stale.confirm());
      stale.close();
    }
    await assert.rejects(staleBatch.confirm());
    staleBatch.close();
    assert.equal(sent.length, sentBefore + (fresh ? 2 : 1));
    assert.equal(signatures(), prior + 1);
  } finally { await owner.dispose(); }
});
