import type { SentryCryptoJob, SentryCryptoResult } from '../../../source/wallet/sentryCryptoJobs.ts';
import { execute as executePaymentWorker } from './fixtures/sentryWorker.ts';
import { prepareRecoveryCredential } from './fixtures/recoveryCredential.ts';
import { testHdKeyExportRuntime } from './fixtures/hdKeyExport.ts';
import { createNativeDappSyscoinHost } from '../src/custody/dappSyscoin.ts';
import { normalizeDappSyscoinRead } from '../../../source/shared/dappSyscoinReads.ts';
import { createTestPrivateAuthentication } from './fixtures/privateAuthentication.ts';
import { operationAuthenticationCancellation } from '../src/core/operationAuthentication.ts';
import { createTestOperationAuthorizer } from './fixtures/operationAuthorization.ts';
import { createTestCredentialPort } from './fixtures/credential.ts';
import { createSentryCollateralCoordinator, createSentryCollateralRegistry, type SentryCollateralReservation } from '../../../source/wallet/sentryCollateral.ts';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createKeyringHost,
  KeyringAccountType,
  SoftwareKeyring,
} from '@sidhujag/sysweb3-keyring/cjs/software.js';
import { convertExtendedKeyVersion } from '@sidhujag/sysweb3-keyring/cjs/utils/derivation-paths.js';
import { getNetworkConfig } from '@sidhujag/sysweb3-network/cjs/networks.js';
import { HDNodeWallet } from 'ethers/wallet';
import { utils as syscoinUtils } from 'syscoinjs-lib';
import { bufferUtils } from 'syscointx-js';
import { findUtxoCoinByRegistration } from '@sidhujag/sysweb3-network/cjs/coin-utils.js';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';

import {
  UTXO_SIGNED_RECORD_KEY,
  UtxoSignedRecords,
  inspectUtxoSignedBundle,
  matchesUtxoSignedDigest,
} from '../../../source/wallet/utxoSignedRecords.ts';
import { observeRetainedUtxo } from '../../../source/wallet/utxoSubmission.ts';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
import { SYSX_ASSET_DECIMALS, SYSX_ASSET_GUID } from '../../../source/shared/syscoinAssetIds.ts';
import { ALLOCATION_SEND_VERSION, getExactAssetAllocations } from '../../../source/utils/syscoinPsbtValues.ts';
import { createNativeUtxoSend } from '../src/custody/utxoSend.ts';
import { getUtxoNetwork, getUtxoSdkNetwork, projectUtxoRegistration, utxoRegistrationData, UTXO_NETWORKS } from '../src/core/utxoNetworks.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { digest, INSTALLATION, nodeConnection } from './storageHelpers.ts';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import { HdKeyExportFlow, keyExportRegistrationHash } from '../src/custody/hdKeyExport.ts';
import { NativeRecoveryCoordinator } from '../src/custody/recovery.ts';
import { createKeyringRuntimeFactory, type KeyringRuntime } from '../src/custody/keyringRuntime.ts';
import { createUtxoBalanceReader } from '../src/core/utxoBalanceReader.ts';
import { NativeUtxoNetworkConflictError } from '../src/custody/accounts.ts';
import { createNativeNetworkView } from '../src/custody/networkView.ts';
import { verifyUtxoRegistration } from '../src/core/utxoReadSession.ts';
import { findWifAddressType, UTXO_IMPORT_TYPES, type UtxoImportAddressType } from '../src/core/utxoAddresses.ts';
import { WALLET_CATALOGUE_KEY, type NativeAccountRecord } from '../src/custody/walletCatalogue.ts';
import { metadata } from './publicWatchFixtures.ts';
import { SENTRY_TX_HEX } from './sentryNodeFixtures.ts';
import { formatBaseUnits } from '../src/core/amounts.ts';

const credentialPort = createTestCredentialPort();

const syntheticPassword = 'synthetic fixture password';
const fixtureAccountStateKey = 'fixture-custody-catalogue';
const phrase =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const bitcoin = syscoinUtils.bitcoinjs;

const litecoinEndpoint = 'https://offline-ltc.invalid/blockbook';
const litecoinRegistration = projectUtxoRegistration({
  id: 'utxo:custom:0123456789abcdef0123456789abcdef', chainId: 2, slip44: 2,
  backendChain: 'Provider-main_2', endpoint: litecoinEndpoint, name: 'Litecoin fixture', explorer: litecoinEndpoint,
});
const testNetworks = [
  { network: getUtxoNetwork('bitcoin'), type: 'HDAccount', spt: false, utxoAddressType: undefined, assetSpec: undefined },
  { network: litecoinRegistration, type: 'HDAccount', spt: false, utxoAddressType: undefined, assetSpec: undefined },
  { network: getUtxoNetwork('syscoin'), type: 'HDAccount', spt: true, utxoAddressType: undefined, assetSpec: undefined },
  { network: getUtxoNetwork('utxo:5700'), type: 'Imported', spt: true, utxoAddressType: 'p2wpkh', assetSpec: undefined },
  { network: getUtxoNetwork('syscoin'), type: 'Imported', spt: true, utxoAddressType: 'p2tr', assetSpec: undefined },
  { network: getUtxoNetwork('syscoin'), type: 'HDAccount', spt: true, utxoAddressType: undefined,
    assetSpec: { assetGuid: '123456', decimals: 3, symbol: 'THREE' } },
] as const;
for (const { network, type, spt, utxoAddressType, assetSpec } of testNetworks)
test(`real native SDK ${spt ? `${assetSpec?.symbol ?? 'SYSX'} on ${network.symbol}` : network.symbol} ${utxoAddressType ?? type} quote, signed bytes, SQLite admission and exact ACK use the same scoped route`, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pali-utxo-signed-'));
  const file = join(directory, 'wallet.sqlite');
  let identityMismatch: 'coin' | 'backend' | 'genesis' | undefined;
  let changeIdentityOnStorage = false;
  const db = nodeConnection(file, { after(kind, sql) {
    if (changeIdentityOnStorage && kind === 'run' && sql.startsWith('INSERT INTO keyring_records')) {
      changeIdentityOnStorage = false; identityMismatch = 'genesis';
    }
  } });
  let storage = await SqliteWalletStorage.open(
    db.connection,
    digest,
    INSTALLATION,
    true
  );
  let ring = new SoftwareKeyring(createKeyringHost(storage.keyringStorage), {
    captureEvmSubmission: null,
  });
  try {
    const sdkNetwork = getUtxoSdkNetwork(network);
    const state = {
      activeAccount: { id: 0, type: KeyringAccountType.HDAccount as KeyringAccountType },
      activeNetwork: sdkNetwork,
      accounts: {
        HDAccount: {} as Record<
          number,
          Awaited<ReturnType<typeof ring.initializeWalletSecurely>>
        >,
        Imported: {} as Record<number, Awaited<ReturnType<typeof ring.importAccount>>>,
        Ledger: {},
        Trezor: {},
        SmartAccount: {},
      },
    };
    ring.setVaultStateGetter(() => state);
    const initialAccount = await ring.initializeWalletSecurely(phrase, syntheticPassword);
    const hd = initialAccount.paymentProfile
      ? await ring.deriveLegacySyscoinHDAccount(0, 'Explicit BIP84 fixture')
      : initialAccount;
    state.accounts.HDAccount[0] = hd;
    const account = type === 'Imported'
      ? await ring.importAccount(bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 13), { network: network.addressNetwork }).toWIF(), 'Fixture WIF', { utxoAddressType })
      : hd;
    if (type === 'Imported') {
      state.accounts.Imported[account.id] = account;
      state.activeAccount = { id: account.id, type: KeyringAccountType.Imported };
    }
    const profileId = await ring.getPrivateRecordProfileId();
    const evmRoot = HDNodeWallet.fromPhrase(phrase);
    let active = true;
    const assertCurrent = () => {
      if (!active) throw new Error('CANCELLED');
    };
    await storage.recovery!.bindIdentity(
      await storage.getWalletFingerprint(),
      {
        address: evmRoot.address,
        publicKey: evmRoot.publicKey,
        profileId,
      },
      assertCurrent
    );
    const asset: { assetGuid: string; decimals: number; symbol: string } | undefined = spt
      ? { ...(assetSpec ?? { assetGuid: SYSX_ASSET_GUID, decimals: SYSX_ASSET_DECIMALS, symbol: 'SYSX' }) } : undefined;
    const originalAsset = asset && { ...asset };
    const assetAmount = asset ? formatBaseUnits('12345678', asset.decimals) : '';
    const assetMaximum = asset ? formatBaseUnits('200000000', asset.decimals) : '';
    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32, 7), 0);
    previous.addOutput(
      bitcoin.address.toOutputScript(account.address, network.addressNetwork),
      100000n
    );
    if (asset) {
      previous.version = ALLOCATION_SEND_VERSION;
      const data = bufferUtils.serializeAssetAllocations([{
        assetGuid: asset.assetGuid,
        values: [{ n: 0, value: new syscoinUtils.BN('200000000') }],
      }]);
      previous.addOutput(bitcoin.payments.embed({ data: [data] }).output, 0n);
    }
    const collateral = previous.clone();
    collateral.outs[0].value = BigInt((network.testnet ? SENTRY_NETWORKS.testnet : SENTRY_NETWORKS.mainnet).collateralSatoshis);
    const previousId = previous.getId(), collateralId = collateral.getId();
    const freeFunding = previous.clone(); freeFunding.ins[0].hash = Buffer.alloc(32, 9);
    const freeFundingId = freeFunding.getId();
    const replacementFunding = previous.clone(); replacementFunding.ins[0].hash = Buffer.alloc(32, 11);
    const replacementFundingId = replacementFunding.getId();
    const assetCarrier = previous.clone();
    assetCarrier.outs[0].value = 330n; // Taproot carrier cannot cover both asset outputs plus fees.
    const feeCollateral = bitcoin.Transaction.fromHex(SENTRY_TX_HEX);
    const payload = Buffer.from(bitcoin.script.decompile(feeCollateral.outs[1].script)[1]);
    // Project the public v80 codec fixture to an internal collateral registration.
    // Its zero hash identifies vout 0, and internal registration has no collateral signature.
    const internal = payload.subarray(0, payload.length - 65);
    assert.equal(internal.at(-1), 65);
    internal.fill(0, 6, 42);
    internal[internal.length - 1] = 0;
    feeCollateral.outs[0].script = previous.outs[0].script;
    feeCollateral.outs[0].value = collateral.outs[0].value;
    feeCollateral.outs[1].script = bitcoin.payments.embed({ data: [internal] }).output;
    const assetCarrierId = assetCarrier.getId(), feeCollateralId = feeCollateral.getId();
    const fragments = asset ? Array.from({ length: 20 }, (_, index) => {
      const transaction = previous.clone(); transaction.ins[0].hash = Buffer.alloc(32, 40 + index);
      transaction.outs[1].script = bitcoin.payments.embed({ data: [bufferUtils.serializeAssetAllocations([{
        assetGuid: asset.assetGuid, values: [{ n: 0, value: new syscoinUtils.BN('10000000') }],
      }])] }).output;
      return transaction;
    }) : [];
    let fragmented = false;
    let useCollateral: false | 'asset' | 'fee' = false;
    let quoteFreeFunding = false;
    let identityFunding = false;
    let retryFunding: InstanceType<typeof bitcoin.Transaction> | undefined;
    let quoteReplacementFunding = false;
    let feeEstimate = '0.00001000';
    let fundingSpentElsewhere = false;
    let reportedConfirmations = 1;
    let reportBlockHash = true;
    const recipient = bitcoin.payments.p2wpkh({
      hash: Buffer.alloc(20, 8),
      network: network.addressNetwork,
    }).address;
    let records = new UtxoSignedRecords(storage.utxoSignedRecords!, storage.utxoSignedRecords!);
    let currentPostAuthority = assertCurrent;
    const calls: string[] = [];
    let throttleFunding: (() => void) | undefined;
    let published: string | undefined;
    let ackId: string | undefined;
    let showSavedTransfer = true;
    let failAck = !!asset;
    const posted: string[] = [];
    const reply = (url: string, data: unknown) => {
      const response = Response.json(data);
      Object.defineProperty(response, 'url', { value: url });
      return response;
    };
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      assert.equal(typeof input, 'string');
      const url = String(input);
      assert(url.startsWith(network.endpoint + '/'), 'Only the original endpoint should receive a retained request');
      const path = url.slice(network.endpoint.length);
      calls.push(`${init?.method} ${path}`);
      if (throttleFunding && path.startsWith('/api/v2/tx/')) {
        throttleFunding();
        const response = new Response(null, { status: 429, headers: { 'Retry-After': '4' } });
        Object.defineProperty(response, 'url', { value: url });
        return response;
      }
      if (path === '/api/v2/') {
        const status = metadata(network);
        if (identityMismatch === 'coin') status.blockbook.coin = 'Wrong coin';
        if (identityMismatch === 'backend') status.backend.chain = network.backendChain === 'main' ? 'test' : 'main';
        return reply(url, { ...status, blockbook: { ...status.blockbook, ...(fragmented ? { rawTxBatch: true } : {}) } });
      }
      if (path === '/api/v2/rawtxs') {
        assert(fragmented);
        assert.equal(init?.method, 'POST');
        const { txids } = JSON.parse(String(init.body));
        assert.deepEqual([...txids].sort(), fragments.map(tx => tx.getId()).sort());
        const byId = new Map(fragments.map(tx => [tx.getId(), tx.toHex()]));
        return reply(url, { transactions: txids.map((txid: string) => ({ txid, hex: byId.get(txid) })) });
      }
      if (path === '/api/v2/block-index/0') return reply(url, { blockHash: identityMismatch === 'genesis' ? 'c'.repeat(64) : network.genesisHash });
      if (path === '/api/v2/estimatefee/1')
        return reply(url, { result: feeEstimate });
      if (path === `/api/v2/xpub/${account.xpub}?tokens=used&details=tokens`)
        return reply(url, { tokens: [] });
      if (path === `/api/v2/utxo/${account.xpub}`) {
        if (fundingSpentElsewhere) return reply(url, []);
        const funding = retryFunding ? [retryFunding] : quoteReplacementFunding ? [replacementFunding] : identityFunding ? [freeFunding] : fragmented ? fragments : quoteFreeFunding ? [previous, freeFunding]
          : useCollateral === 'fee' ? [assetCarrier, feeCollateral]
          : [useCollateral === 'asset' ? collateral : previous];
        return reply(url, funding.map((transaction) => ({
          txid: transaction.getId(),
          vout: 0,
          value: transaction.outs[0].value.toString(),
          address: account.address,
          confirmations: 10,
          ...(type === 'HDAccount' ? { path: `m/84'/${network.slip44}'/0'/0/0` } : {}),
          ...(asset && transaction !== feeCollateral ? { assetInfo: { assetGuid: originalAsset!.assetGuid, value: fragmented ? '10000000' : '200000000' } } : {}),
        })));
      }
      if (retryFunding && path === `/api/v2/tx/${retryFunding.getId()}`)
        return reply(url, { hex: retryFunding.toHex() });
      if (path === `/api/v2/tx/${previousId}`)
        return reply(url, { hex: previous.toHex() });
      if (path === `/api/v2/tx/${freeFundingId}`)
        return reply(url, { hex: freeFunding.toHex() });
      if (path === `/api/v2/tx/${replacementFundingId}`)
        return reply(url, { hex: replacementFunding.toHex() });
      if (path === `/api/v2/tx/${collateralId}`)
        return reply(url, { hex: collateral.toHex() });
      if (path === `/api/v2/tx/${assetCarrierId}`)
        return reply(url, { hex: assetCarrier.toHex() });
      if (path === `/api/v2/tx/${feeCollateralId}`)
        return reply(url, { hex: feeCollateral.toHex() });
      const fragment = fragments.find((transaction) => path === `/api/v2/tx/${transaction.getId()}`);
      if (fragment) return reply(url, { hex: fragment.toHex() });
      if (path === '/api/v2/sendtx/' && init?.method === 'POST') {
        published = init.body as string;
        posted.push(published);
        const tx = bitcoin.Transaction.fromHex(published);
        const signedId: string = tx.getId();
        ackId = signedId;
        const retained = await records.readExact(
          { keyring: ring, assertCurrent: currentPostAuthority },
          {
            chainId: network.chainId,
            slip44: network.slip44,
            genesisHash: network.genesisHash,
            account: { id: account.id, type, xpub: account.xpub },
          },
          signedId
        );
        assert(retained && matchesUtxoSignedDigest(retained, published));
        assert.equal(Object.hasOwn(retained, 'rawTransaction'), false);
        assert(bitcoin.Transaction.fromHex(retained.unsignedTransaction).ins.every((input: { script: Uint8Array; witness: Uint8Array[] }) => input.script.length === 0 && input.witness.length === 0));
        if (failAck) {
          failAck = false;
          throw new Error('Offline acknowledgement interrupted');
        }
        return reply(url, { result: ackId });
      }
      if (ackId && path === `/api/v2/tx/${ackId}`)
        return reply(url, !showSavedTransfer ? {} : {
          txid: ackId,
          hex: published,
          confirmations: reportedConfirmations,
          ...(reportedConfirmations > 0 && reportBlockHash ? { blockHash: 'a'.repeat(64) } : {}),
        });
      throw new Error(`Unexpected offline fixture route ${path}`);
    };
    let protectedCollateral:SentryCollateralReservation[] = [];
    const collateralScope={walletIdentity:'fixture-owner',genesisHash:network.genesisHash};
    const collateralRegistry=createSentryCollateralRegistry({
      keyFor:async()=>`fixture:${network.genesisHash}`,
      read:async()=>protectedCollateral,
      write:async(_key,next,check,expected)=>{check();assert.equal(expected,protectedCollateral);protectedCollateral=next;},
    },createSentryCollateralCoordinator());
    const protection=Object.values(SENTRY_NETWORKS).some(item=>item.chainId===network.chainId&&item.genesisHash===network.genesisHash)
      ? {scope:collateralScope,registry:collateralRegistry} : null;
    const recordOwner = {
      chainId: network.chainId,
      slip44: network.slip44,
      genesisHash: network.genesisHash,
      account: { id: account.id, type, xpub: account.xpub },
    };
    const recordSession = () => ({ keyring: ring, assertCurrent: currentPostAuthority });
    const retainedTransfers = () => records.list(recordSession(), recordOwner);
    const observeTransfer = (txid: string, currentNetwork = network) => observeRetainedUtxo({
      backendChain: currentNetwork.backendChain,
      fetch: fetcher,
      owner: recordOwner,
      records,
      session: recordSession(),
      signal: new AbortController().signal,
      txid,
    });
    let authenticationHook: (() => Promise<void>) | undefined;
    let clockOffset = 0;
    const operationAuthorization = createTestOperationAuthorizer(async (credential, check) => {
      check();
      assert.deepEqual(credential, { method: 'device' });
      await authenticationHook?.();
    }, (input: Parameters<Parameters<typeof createNativeUtxoSend>[8]['authorize']>[1]) => JSON.stringify([input.psbt.psbt, input.psbt.assets]));
    const openSend = (assertOwner: () => void, currentNetwork = network) => createNativeUtxoSend(
      currentNetwork,
      {
        profileId,
        account: {
          id: account.id,
          type,
          address: account.address,
          xpub: account.xpub,
        },
        network: {
          kind: 'syscoin',
          chainId: network.chainId,
          slip44: network.slip44,
          currency: sdkNetwork.currency,
          genesisHash: network.genesisHash,
          url: currentNetwork.endpoint,
        },
      },
      { keyring: ring, assertCurrent: assertOwner },
      ring.syscoinTransaction,
      records,
      fetcher,
      ring.getAddress,
      protection,
      {
        authorize: operationAuthorization.authorizeOperation,
        release: operationAuthorization.releaseOperationAuthorization,
        async sign(receipt, input, read, check) {
          operationAuthorization.consume(receipt, input, check);
          const result = await ring.syscoinTransaction.signPSBT(input, read);
          check(); return result;
        },
      },
      () => performance.now() + clockOffset,
    );
    if (network === litecoinRegistration) {
      assert.throws(() => openSend(assertCurrent), /network is unavailable/);
      assert.equal(posted.length, 0);
      return;
    }
    const send = openSend(assertCurrent);
    if (network.id === 'bitcoin') t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    async function cancelThrottledReview(expectedParents: number,
      prepare: (onProgress: (completed: number, total: number) => void) => Promise<unknown>) {
      const firstRead = Promise.withResolvers<void>();
      const priorTxids = (await retainedTransfers()).map(row => row.txid).sort();
      const priorPosts = posted.length;
      const signer = t.mock.method(ring.syscoinTransaction, 'signPSBT');
      let throttledReads = 0;
      const checking = prepare((completed, total) => {
        assert.equal(completed, 0);
        assert.equal(total, expectedParents);
        throttleFunding = () => { throttledReads++; firstRead.resolve(); };
      });
      try {
        await Promise.race([firstRead.promise, checking.then(() => { throw new Error('Expected a throttled funding read'); })]);
        await new Promise(resolve => setImmediate(resolve));
        send.cancel();
        await assert.rejects(checking, /CANCELLED/);
        assert.equal(throttledReads, 1);
        assert.equal(signer.mock.callCount(), 0);
        assert.equal(posted.length, priorPosts);
        assert.deepEqual((await retainedTransfers()).map(row => row.txid).sort(), priorTxids);
      } finally {
        throttleFunding = undefined;
        // The simulated 429 must not pace every subsequent quote for this origin.
        t.mock.timers.tick(60_001);
        signer.mock.restore();
        calls.length = 0;
      }
    }

    for (const mismatch of ['coin', 'backend', 'genesis'] as const) {
      identityMismatch = mismatch;
      const before = calls.length;
      await assert.rejects(send.prepare({ amount: asset ? assetAmount : '0.0004', recipient, ...(asset ? { asset } : {}) }));
      assert(calls.slice(before).every(call => call === 'GET /api/v2/' || call === 'GET /api/v2/block-index/0'));
      assert.equal(posted.length, 0);
    }
    identityMismatch = undefined; calls.length = 0;
    if (network.id === 'bitcoin' || network === litecoinRegistration) {
      await t.test('MAX verifies both parents individually on an older Blockbook', async () => {
        quoteFreeFunding = true;
        const before = calls.length;
        try {
          const review = await send.prepare({ amount: '', recipient, max: true });
          assert(BigInt(review.outputs[0]!.amountSatoshis) > 100000n);
          const traffic = calls.slice(before);
          assert.deepEqual(traffic.filter(call => call.startsWith('GET /api/v2/tx/')).sort(),
            [previousId, freeFundingId].map(txid => 'GET /api/v2/tx/' + txid).sort());
          assert(!traffic.some(call => call.endsWith('/api/v2/rawtxs')));
        } finally {
          send.cancel();
          quoteFreeFunding = false;
          calls.length = 0;
        }
      });
    }

    if (network.id === 'bitcoin') {
      const core = ring.syscoinTransaction as unknown as { createUnsignedPSBT(input: { feeRateBN: { toString(): string } }): Promise<unknown> };
      const builder = t.mock.method(core, 'createUnsignedPSBT');
      const previousEstimate = feeEstimate;
      try {
        feeEstimate = '0.00001126';
        const quote = await send.feeRecommendations();
        assert(quote > 1e-8 && quote < 1.2e-8);
        for (const kind of ['low', 'high'] as const) {
          await send.prepare({ amount: '0.0004', recipient, feeChoice: { kind } });
          assert.equal(builder.mock.calls.at(-1)!.arguments[0].feeRateBN.toString(), kind === 'low' ? '1' : '2');
        }
      } finally { feeEstimate = previousEstimate; }
      await send.prepare({ amount: '0.0004', recipient, feeChoice: { kind: 'custom', satPerVbyte: '7' } });
      assert.equal(builder.mock.calls.at(-1)!.arguments[0].feeRateBN.toString(), '7');
      builder.mock.restore();
      const low = await send.prepare({ amount: '0.0004', recipient, max: true, feeChoice: { kind: 'custom', satPerVbyte: '7' } });
      const high = await send.prepare({ amount: '0.0004', recipient, max: true, feeChoice: { kind: 'custom', satPerVbyte: '14' } });
      assert(BigInt(high.outputs[0]!.amountSatoshis) < BigInt(low.outputs[0]!.amountSatoshis));
      send.cancel(); calls.length = 0;
      quoteFreeFunding = true;
      try {
        await cancelThrottledReview(2, progress => send.prepare({ amount: '', recipient, max: true }, progress));
      } finally {
        quoteFreeFunding = false;
      }
    }

    const protectFunding=async()=>{
      const admission=await collateralRegistry.captureSentryCollateralAdmission(collateralScope);
      await collateralRegistry.reserveSentryCollateral({...collateralScope,admission,assertCurrent:currentPostAuthority,
        reservation:{txid:previousId,vout:0,proTxHash:'ab'.repeat(32)}});
    };
    const releaseFunding=()=>collateralRegistry.releaseSentryCollateral({...collateralScope,assertCurrent:currentPostAuthority,
      reservation:{txid:previousId,vout:0,proTxHash:'ab'.repeat(32)}});
    if(protection){
      const draft={amount:asset?assetAmount:'0.0005',recipient,...(asset?{asset}: {})};
      const sign=t.mock.method(ring.syscoinTransaction,'signPSBT');
      const quote=ring.syscoinTransaction.getEstimateSysTransactionFee.bind(ring.syscoinTransaction);
      await protectFunding();
      const excluded=t.mock.method(ring.syscoinTransaction,'getEstimateSysTransactionFee',(...args:Parameters<typeof quote>)=>{
        assert(args[0].excludedOutpoints?.some(point=>point.txid===previousId&&point.vout===0));return quote(...args);
      });
      await assert.rejects(send.prepare(draft));excluded.mock.restore();await releaseFunding();
      const stale=await send.prepare(draft);await protectFunding();
      await assert.rejects(send.confirm(stale, { method: 'device' }),/protected Sentry Node collateral/);
      assert.equal(sign.mock.callCount(),0);assert.deepEqual(posted,[]);await releaseFunding();
      const signOriginal=ring.syscoinTransaction.signPSBT.bind(ring.syscoinTransaction);sign.mock.restore();
      const hold=t.mock.method(ring.syscoinTransaction,'signPSBT',async(...args:Parameters<typeof signOriginal>)=>{
        const signed=await signOriginal(...args);await protectFunding();return signed;
      });
      const signedBeforeLink=await send.prepare(draft);
      await assert.rejects(send.confirm(signedBeforeLink, { method: 'device' }),/protected Sentry Node collateral/);
      assert.equal(hold.mock.callCount(),1);assert.deepEqual(posted,[]);assert.deepEqual(await retainedTransfers(),[]);
      hold.mock.restore();await releaseFunding();calls.length=0;
    }
    if (asset) {
      const sign = t.mock.method(ring.syscoinTransaction, 'signPSBT');
      const quote = ring.syscoinTransaction.getEstimateSysTransactionFee.bind(ring.syscoinTransaction);
      const draft = { amount: assetAmount, recipient, asset, rbf: false };
      await assert.rejects(send.prepare({ ...draft, amount: '10000000000.00000000' }), { code: 'INVALID_INPUT' });
      await assert.rejects(send.prepare({ ...draft, rbf: 'false' as unknown as boolean }), { code: 'INVALID_INPUT' });
      assert.equal(calls.length, 0);
      useCollateral = utxoAddressType === 'p2tr' ? 'fee' : 'asset';
      await assert.rejects(send.prepare(draft), {
        code: 'UTXO_POSSIBLE_SENTRY_COLLATERAL',
        transactionNotBroadcast: true,
      });
      if (useCollateral === 'fee') {
        assert.equal(feeCollateral.version, 80);
        assert.equal(findWifAddressType(account.address, network), 'p2tr');
        assert(calls.includes(`GET /api/v2/tx/${feeCollateralId}`));
      }
      useCollateral = false;
      const defaultOptions = await send.prepare({ ...draft, rbf: undefined });
      assert.deepEqual(defaultOptions.transactionOptions, { rbf: true, zdag: false });
      const zdag = await send.prepare(draft);
      assert.deepEqual(zdag.transactionOptions, { rbf: false, zdag: true });
      const maxQuote = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', (...args: Parameters<typeof quote>) => {
        assert.equal(args[0].amount, '2.00000000');
        assert.equal(args[0].txOptions.rbf, false);
        assert.equal(args[0].nativeSweep, undefined); assert.equal(args[0].isMax, undefined);
        return quote(...args);
      });
      const maximum = await send.prepare({ ...draft, amount: assetMaximum, max: true });
      assert.equal(maximum.outputs[0]?.asset?.rawAmount, '200000000');
      assert.equal(maximum.outputs.slice(1).some((output) => output.asset), false);
      maxQuote.mock.restore();
      fragmented = true;
      const fragmentStart = calls.length;
      const large = await send.prepare({ ...draft, amount: assetMaximum, max: true });
      assert.deepEqual(large.transactionOptions, { rbf: true, zdag: false, zdagUnavailable: true });
      assert.equal(large.outputs[0]?.asset?.rawAmount, '200000000');
      const fragmentReads = calls.slice(fragmentStart);
      assert.equal(fragmentReads.filter(call => call === 'POST /api/v2/rawtxs').length, 1);
      assert.equal(fragmentReads.filter(call => call.startsWith('GET /api/v2/tx/')).length, 0);
      fragmented = false;
      assert.equal(sign.mock.callCount(), 0);
      assert.deepEqual(await retainedTransfers(), []);
      assert.deepEqual(posted, []);
      async function whileQuoteHeld<T>(action: (pending: ReturnType<typeof send.prepare>) => Promise<T>): Promise<T> {
        let release!: () => void;
        let entered!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const enteredQuote = new Promise<void>((resolve) => { entered = resolve; });
        const heldQuote = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', async (...args: Parameters<typeof quote>) => {
          entered();
          await held;
          assert.equal(args[0].token?.guid, originalAsset!.assetGuid);
          assert.equal(args[0].amount, '0.12345678');
          assert.equal(args[0].txOptions.rbf, false);
          return quote(...args);
        });
        const pending = send.prepare(draft);
        try {
          await enteredQuote;
          const result = action(pending);
          release();
          return await result;
        } finally {
          release();
          draft.asset.assetGuid = originalAsset!.assetGuid;
          draft.asset.decimals = originalAsset!.decimals;
          draft.rbf = false;
          heldQuote.mock.restore();
        }
      }
      await whileQuoteHeld((pending) => {
        const rejected = assert.rejects(pending, /CANCELLED/);
        send.cancel();
        return rejected;
      });
      assert.equal(sign.mock.callCount(), 0);
      assert.deepEqual(await retainedTransfers(), []);
      assert.deepEqual(posted, []);

      const wrongAmountQuote = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', (...[options, read]: Parameters<typeof quote>) =>
        quote({ ...options, amount: '0.12345679' }, read));
      await assert.rejects(send.prepare(draft), /PSBT does not match the ordinary SPT review/);
      wrongAmountQuote.mock.restore();
      const extraDataQuote = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', async (...args: Parameters<typeof quote>) => {
        const result = await quote(...args);
        const psbt = PsbtUtils.fromPali(result.psbt, sdkNetwork);
        psbt.addOutput({ script: bitcoin.payments.embed({ data: [Buffer.from('extra')] }).output, value: 0n });
        return { ...result, psbt: PsbtUtils.toPali(psbt) };
      });
      await assert.rejects(send.prepare(draft), /Invalid ordinary SPT data output/);
      extraDataQuote.mock.restore();
      assert.equal(sign.mock.callCount(), 0);
      assert.deepEqual(posted, []);

      const callStart = calls.length;
      const review = await whileQuoteHeld((pending) => {
        asset.assetGuid = '123457';
        asset.decimals = 0;
        draft.rbf = true;
        return pending;
      });
      assert.equal(calls.slice(callStart).filter((call) => call.includes('/api/v2/xpub/')).length, 0, 'Ordinary SPT quotes use locally issued change without address-discovery RPC');
      assert.deepEqual(review.assetDisplay, originalAsset);
      assert.deepEqual(review.transactionOptions, { rbf: false, zdag: true });
      assert.equal(review.outputs[0]?.address, recipient);
      assert.deepEqual(review.outputs[0]?.asset, { assetGuid: originalAsset!.assetGuid, rawAmount: '12345678' });
      assert.equal(review.outputs[0]?.amountSatoshis, '294');
      const change = review.outputs.find(({ address, asset }) => address !== recipient && asset);
      assert.equal(change?.asset?.rawAmount, '187654322');
      assert.equal(change?.address === account.address, type === 'Imported');
      if (type === 'HDAccount') {
        const saved = await storage.utxoSignedRecords!.read(profileId);
        assert(saved);
        const issued = inspectUtxoSignedBundle(saved, profileId).discovery?.flatMap(({ paths }) => paths).find(({ branch }) => branch === 1);
        assert(issued, 'The real allocator durably retains the reviewed change path');
        assert.equal(issued.address, change?.address);
        assert.equal(issued.path, `m/84'/${network.slip44}'/${account.id}'/1/${issued.index}`);
        assert.equal(issued.script, Buffer.from(bitcoin.address.toOutputScript(issued.address, network.addressNetwork)).toString('hex'));
      }
      assert(BigInt(review.feeSatoshis) > 0n);
      await assert.rejects(send.confirm({ ...review }, { method: 'device' }), /NOT_READY/);
      assert.equal(sign.mock.callCount(), 0);
      assert.deepEqual(posted, []);
      await assert.rejects(send.confirm(review, { method: 'device' }), { code: 'UTXO_SUBMISSION_UNKNOWN' });
      assert.equal(sign.mock.callCount(), 1);
      assert.equal(posted.length, 1);
      const signed = bitcoin.Transaction.fromHex(posted[0]!);
      assert.equal(signed.version, ALLOCATION_SEND_VERSION);
      assert(signed.ins.every(({ sequence }: { sequence: number }) => sequence >= 0xfffffffe));
      const allocations = getExactAssetAllocations(signed);
      assert.equal(allocations[0]?.assetGuid, originalAsset!.assetGuid);
      assert.equal(allocations[0]?.values.find(({ n }) =>
        bitcoin.address.fromOutputScript(signed.outs[n].script, network.addressNetwork) === recipient
      )?.value, '12345678');
      // This direct SDK fixture owns the account map as a host would. Persist it
      // with the vault/journal and hydrate a fresh object from the reopened DB.
      await storage.keyringStorage.set(fixtureAccountStateKey, state);
      send.cancel();
      active = false;
      await ring.destroy();
      await storage.close();
      storage = await SqliteWalletStorage.open(nodeConnection(file).connection, digest, INSTALLATION, false);
      const persistedState = await storage.keyringStorage.get(fixtureAccountStateKey) as typeof state;
      assert.notEqual(persistedState, state);
      assert.equal(persistedState.activeAccount.id, account.id);
      assert.equal(persistedState.activeAccount.type, KeyringAccountType[type]);
      ring = new SoftwareKeyring(createKeyringHost(storage.keyringStorage), { captureEvmSubmission: null });
      ring.setVaultStateGetter(() => persistedState);
      assert.equal((await ring.unlock(syntheticPassword)).canLogin, true);
      assert.equal(await ring.getPrivateRecordProfileId(), profileId);
      currentPostAuthority = () => assert.equal(ring.isUnlocked(), true);
      records = new UtxoSignedRecords(storage.utxoSignedRecords!, storage.utxoSignedRecords!);
      const freshSign = t.mock.method(ring.syscoinTransaction, 'signPSBT');
      const reopened = openSend(currentPostAuthority);
      if (network.id === 'syscoin' && type === 'HDAccount') {
        // The real lost-ACK journal and a full collateral registry overlap once:
        // 1001 source entries must remain 1000 unique exclusions, with no truncation.
        const owner = { chainId: network.chainId, slip44: network.slip44, genesisHash: network.genesisHash,
          account: { id: account.id, type, xpub: account.xpub } };
        const retained = await records.fundingExclusions({ keyring: ring, assertCurrent: currentPostAuthority }, owner);
        assert.deepEqual(retained.outpoints, [{ txid: previousId, vout: 0 }]);
        protectedCollateral = [{ txid: previousId, vout: 0, proTxHash: 'ab'.repeat(32) },
          ...Array.from({ length: 999 }, (_, index) => ({ txid: (index + 1).toString(16).padStart(64, '0'), vout: 0, pendingRegistration: true as const }))];
        assert.equal(retained.outpoints.length + protectedCollateral.length, 1001);
        const expected = new Set([...retained.outpoints, ...protectedCollateral].map(({ txid, vout }) => `${txid}:${vout}`));
        assert.equal(expected.size, 1000); assert(!expected.has(`${freeFundingId}:0`));
        const before = (await storage.recovery.readSnapshot()).records.find(({ key }) => key === UTXO_SIGNED_RECORD_KEY)!.value;
        const postsBefore = posted.length, signaturesBefore = freshSign.mock.callCount();
        const originalQuote = ring.syscoinTransaction.getEstimateSysTransactionFee.bind(ring.syscoinTransaction);
        let exclusions: Parameters<typeof originalQuote>[0]['excludedOutpoints'];
        const quote = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', async (...args: Parameters<typeof originalQuote>) => {
          exclusions = args[0].excludedOutpoints;
          const result = await originalQuote(...args); // Exercise the SDK's real 1000-entry admission.
          const inputs: readonly { hash: Uint8Array; index: number }[] = PsbtUtils.fromPali(result.psbt, sdkNetwork).txInputs;
          assert.deepEqual(inputs.map(({ hash, index }) => ({ txid: Buffer.from(hash).reverse().toString('hex'), vout: index })), [{ txid: freeFundingId, vout: 0 }]);
          return result;
        });
        quoteFreeFunding = true;
        try {
          const additional = await reopened.prepare({ amount: assetAmount, recipient, asset });
          assert(additional.outputs.some(output => output.address === recipient));
          assert.equal(exclusions!.length, 1000);
          assert.deepEqual(new Set(exclusions!.map(({ txid, vout }) => `${txid}:${vout}`)), expected);
          assert.equal(freshSign.mock.callCount(), signaturesBefore); assert.equal(posted.length, postsBefore);
          assert.equal((await storage.recovery.readSnapshot()).records.find(({ key }) => key === UTXO_SIGNED_RECORD_KEY)!.value, before);
        } finally {
          quote.mock.restore(); quoteFreeFunding = false; protectedCollateral = []; reopened.cancel();
        }
      }
      const afterRestart = calls.length;
      assert.deepEqual(await retainedTransfers(), [{ txid: signed.getId(), accepted: false }]);
      await assert.rejects(reopened.confirm(review, { method: 'device' }), /NOT_READY/);
      showSavedTransfer = false;
      assert.equal(await observeTransfer(signed.getId()), 'unknown');
      assert.equal(sign.mock.callCount(), 1);
      assert.equal(freshSign.mock.callCount(), 0);
      assert.deepEqual(calls.slice(afterRestart), ['GET /api/v2/', 'GET /api/v2/block-index/0', `GET /api/v2/tx/${signed.getId()}`]);
      assert.equal(posted.length, 1);
      return;
    }
    await assert.rejects(send.prepare({
      amount: '1', recipient,
      asset: { assetGuid: SYSX_ASSET_GUID, decimals: SYSX_ASSET_DECIMALS, symbol: 'SYSX' },
    }), { code: 'INVALID_INPUT' });
    assert.equal(calls.length, 0);
    const unsupportedVersions = network === litecoinRegistration ? [1, 2, 16] : [2, 16];
    for (const version of unsupportedVersions) {
      const unsupported = bitcoin.address.toBech32(Buffer.alloc(32, 9), version, network.addressNetwork.bech32);
      await assert.rejects(send.prepare({ amount: '0.0004', recipient: unsupported }), { code: 'INVALID_INPUT' });
      assert.equal(calls.length, 0);
    }
    if (network.id === 'bitcoin' && type === 'HDAccount') {
      const sign = t.mock.method(ring.syscoinTransaction, 'signPSBT');
      const credential = { method: 'device' as const };
      const preserved = await send.prepare({ amount: '0.0004', recipient });
      authenticationHook = async () => { throw Error('INVALID_CREDENTIAL'); };
      await assert.rejects(send.confirm(preserved, credential), /INVALID_CREDENTIAL/);
      assert.equal(sign.mock.callCount(), 0);
      assert.deepEqual(posted, []);
      try {
        for (const retirement of ['cancel', 'expiry', 'owner'] as const) {
          const reviewed = retirement === 'cancel' ? preserved : await send.prepare({ amount: '0.0004', recipient });
          const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
          authenticationHook = async () => { entered.resolve(); await release.promise; };
          const pending = send.confirm(reviewed, credential);
          const rejected = assert.rejects(pending, /CANCELLED/);
          await entered.promise;
          if (retirement === 'cancel') send.cancel();
          else if (retirement === 'expiry') clockOffset += 90_001;
          else active = false;
          release.resolve();
          await rejected;
          assert.equal(send.isReviewCurrent(reviewed), false);
          active = true;
          authenticationHook = undefined;
          assert.equal(sign.mock.callCount(), 0);
          assert.deepEqual(posted, []);
          assert.deepEqual(await retainedTransfers(), []);
        }
      } finally {
        active = true;
        authenticationHook = undefined;
        sign.mock.restore();
        send.cancel();
      }
    }
    if (network.id === 'bitcoin' && type === 'HDAccount') {
      await t.test('an input spent after review retires the quote before signing', async () => {
        const reviewed = await send.prepare({ amount: '0.0004', recipient });
        const sign = t.mock.method(ring.syscoinTransaction, 'signPSBT');
        const priorRecords = await retainedTransfers();
        const callStart = calls.length;
        fundingSpentElsewhere = true;
        try {
          await assert.rejects(send.confirm(reviewed, { method: 'device' }), {
            code: 'UTXO_REVIEW_FUNDING_CHANGED',
            transactionNotBroadcast: true,
          });
          assert.equal(send.isReviewCurrent(reviewed), false);
          assert.equal(sign.mock.callCount(), 0);
          assert.equal(calls.slice(callStart).filter(call => call.startsWith('GET /api/v2/utxo/')).length, 1);
          assert.equal(calls.slice(callStart).some(call => call.startsWith('POST')), false);
          assert.deepEqual(await retainedTransfers(), priorRecords);
        } finally {
          fundingSpentElsewhere = false;
          sign.mock.restore();
        }
      });
    }
    let review = await send.prepare({ amount: '0.0004', recipient });
    assert.deepEqual(review.transactionOptions, { rbf: true });
    assert.equal(review.outputs[0]?.address, recipient);
    assert.equal(review.outputs[0]?.amountSatoshis, '40000');
    const change = review.outputs[1];
    assert(change && change.address !== account.address && change.address !== recipient);
    assert.equal(bitcoin.address.fromOutputScript(bitcoin.address.toOutputScript(change.address, network.addressNetwork), network.addressNetwork), change.address);
    assert(BigInt(review.feeSatoshis) > 0n);
    assert.equal(calls.filter((entry) => entry.startsWith('POST')).length, 0);
    await assert.rejects(send.confirm({ ...review }, { method: 'device' }), /NOT_READY/);
    const originalSign = ring.syscoinTransaction.signPSBT.bind(ring.syscoinTransaction);
    const dishonestSign = t.mock.method(ring.syscoinTransaction, 'signPSBT', async (...args: Parameters<typeof originalSign>) => {
      const signed = await originalSign(...args);
      const psbt = PsbtUtils.fromPali(signed, sdkNetwork);
      const witness = psbt.data.inputs[0]?.witnessUtxo;
      assert(witness);
      witness.value += 1n;
      return PsbtUtils.toPali(psbt);
    });
    await assert.rejects(send.confirm(review, { method: 'device' }), {
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    });
    assert.equal(calls.filter((entry) => entry.startsWith('POST')).length, 0);
    assert.equal((await retainedTransfers()).length, 0);
    dishonestSign.mock.restore();
    const quote = ring.syscoinTransaction.getEstimateSysTransactionFee.bind(ring.syscoinTransaction);
    const wrongOptions = t.mock.method(ring.syscoinTransaction, 'getEstimateSysTransactionFee', (...[options, read]: Parameters<typeof quote>) =>
      quote({ ...options, txOptions: { rbf: true } }, read));
    await assert.rejects(send.prepare({ amount: '0.0004', recipient, rbf: false }), /UTXO_OPTIONS_CHANGED/);
    wrongOptions.mock.restore();
    review = await send.prepare({ amount: '0.0004', recipient, rbf: false });
    assert.deepEqual(review.transactionOptions, { rbf: false });
    const { txid } = await send.confirm(review, { method: 'device' });
    assert(bitcoin.Transaction.fromHex(published!).ins.every(({ sequence }: { sequence: number }) => sequence >= 0xfffffffe));
    assert.equal(txid, ackId);
    assert.equal(calls.filter((entry) => entry.startsWith('POST')).length, 1);
    assert.equal(await observeTransfer(txid), 'confirmed');
    const afterStatus = calls.length;
    showSavedTransfer = false;
    assert.deepEqual(await retainedTransfers(), []);
    assert.equal(calls.length, afterStatus, 'Reading local transaction tracking must not query the network');
    showSavedTransfer = true;
    if (network === litecoinRegistration) {
      const replacement = projectUtxoRegistration({
        ...utxoRegistrationData(network),
        endpoint: 'https://new-ltc.invalid/other-wallet',
      });
      state.activeNetwork = getUtxoSdkNetwork(replacement);
      const beforeCheck = calls.length;
      showSavedTransfer = false;
      assert.equal(await observeTransfer(txid, replacement), 'unknown');
      assert.deepEqual(calls.slice(beforeCheck), ['GET /api/v2/', 'GET /api/v2/block-index/0', `GET /api/v2/tx/${txid}`]);
      assert.equal(posted.length, 1);
      assert.equal(state.activeNetwork.url, replacement.endpoint);
      state.activeNetwork = getUtxoSdkNetwork(network);
    }
    const persisted = (await storage.recovery!.readSnapshot()).records.find(
      (entry) => entry.key === UTXO_SIGNED_RECORD_KEY
    );
    assert(persisted && !persisted.value.includes(published!));
    if (network !== litecoinRegistration) {
      identityFunding = true;
      const late = await send.prepare({ amount: asset ? assetAmount : '0.0004', recipient, ...(asset ? { asset } : {}) });
      const signOriginal = ring.syscoinTransaction.signPSBT.bind(ring.syscoinTransaction);
      const sign = t.mock.method(ring.syscoinTransaction, 'signPSBT', async (...args: Parameters<typeof signOriginal>) => {
        const result = await signOriginal(...args);
        if (network.id === 'bitcoin') identityMismatch = 'genesis';
        else changeIdentityOnStorage = true;
        return result;
      });
      const beforePosts = posted.length;
      try {
        await assert.rejects(send.confirm(late, { method: 'device' }), { code: 'UTXO_SUBMISSION_NOT_DISPATCHED' });
        assert.equal(sign.mock.callCount(), 1);
        assert.equal(posted.length, beforePosts);
        assert.equal(identityMismatch, 'genesis');
        assert((await storage.recovery.readSnapshot()).records.some(row => row.key === UTXO_SIGNED_RECORD_KEY));
      } finally { sign.mock.restore(); identityMismatch = undefined; changeIdentityOnStorage = false; identityFunding = false; calls.length = 0; }
    }
    if (network.id === 'bitcoin' && type === 'HDAccount') {
      await t.test('pending Bitcoin sends can be reviewed and signed for Speed Up and Cancel without a fee estimate', async (replacementTest) => {
        quoteReplacementFunding = true;
        reportedConfirmations = 0;
        const credential = { method: 'device' as const };
        const fee = { kind: 'automatic' as const };
        const original = await send.prepare({ amount: '0.0004', recipient, rbf: true });
        const { txid: originalId } = await send.confirm(original, credential);
        assert.equal(bitcoin.Transaction.fromHex(published!).version, 2);
        assert.deepEqual(await send.availableReplacements(originalId, assertCurrent), ['speed-up', 'cancel']);
        const speedUp = { txid: originalId, mode: 'speed-up' as const };
        feeEstimate = '0';
        replacementTest.after(() => { feeEstimate = '0.00001000'; });
        for (const mode of ['speed-up', 'cancel'] as const)
          await cancelThrottledReview(1, progress => send.prepareReplacement({ txid: originalId, mode }, fee, progress));
        const initialReview = await send.prepareReplacement(speedUp, fee);
        assert.deepEqual(initialReview.outputs[0], original.outputs[0]);
        assert(BigInt(initialReview.feeSatoshis) > BigInt(original.feeSatoshis));
        assert.equal(initialReview.replacement?.previousFeeSatoshis, original.feeSatoshis);
        await assert.rejects(send.confirm({ ...initialReview }, credential), /NOT_READY/);
        reportedConfirmations = 1;
        reportBlockHash = false;
        const before = posted.length;
        const sign = t.mock.method(ring.syscoinTransaction, 'signPSBT');
        try {
          await assert.rejects(send.confirm(initialReview, credential), /NOT_READY/);
          assert.equal(sign.mock.callCount(), 0);
          assert.equal(posted.length, before);
        } finally { sign.mock.restore(); }
        reportedConfirmations = 0;
        const reviewedSpeedUp = await send.prepareReplacement(speedUp, fee);
        const { txid: bumpedId } = await send.confirm(reviewedSpeedUp, credential);
        assert.notEqual(bumpedId, originalId);
        assert.deepEqual(await send.availableReplacements(originalId, assertCurrent), []);
        const cancellation = await send.prepareReplacement({ txid: bumpedId, mode: 'cancel' }, fee);
        assert.equal(cancellation.outputs.length, 1);
        assert.equal(cancellation.outputs[0]?.address, reviewedSpeedUp.outputs[1]?.address);
        assert(BigInt(cancellation.feeSatoshis) > BigInt(reviewedSpeedUp.feeSatoshis));
        const { txid: cancelled } = await send.confirm(cancellation, credential);
        assert.notEqual(cancelled, bumpedId);
        assert.deepEqual(await send.availableReplacements(bumpedId, assertCurrent), []);
        // The exact indexer observation can promote a retained row before the
        // asynchronous ACK write completes.
        assert.equal(await observeTransfer(cancelled), 'seen');
        const labelled = [originalId, bumpedId, cancelled];
        const submissionUrl = `${network.endpoint}/api/v2/sendtx/`;
        assert.deepEqual(await records.activityReplacementKinds(recordSession(), recordOwner, submissionUrl, labelled),
          new Map([[bumpedId, 'speed-up'], [cancelled, 'cancel']]));
        assert.deepEqual(await records.activityReplacementKinds(recordSession(), recordOwner, 'https://other.invalid/api/v2/sendtx/', labelled), new Map());
        assert.deepEqual(await records.activityReplacementKinds(recordSession(), {
          ...recordOwner, account: { ...recordOwner.account, id: recordOwner.account.id + 1 },
        }, submissionUrl, labelled), new Map());
        assert.equal(posted.length, before + 2);
      });
    }
    if (!asset) {
      await t.test('native sends identify still-listed reserved funds after a lost acknowledgement', async () => {
        retryFunding = previous.clone();
        retryFunding.ins[0].hash = Buffer.alloc(32, 13);
        failAck = true;
        const draft = network.id === 'bitcoin' ? { amount: '0.0003', recipient }
          : { amount: '', recipient, max: true };
        const reviewed = await send.prepare(draft);
        await assert.rejects(send.confirm(reviewed, { method: 'device' }), { code: 'UTXO_SUBMISSION_UNKNOWN' });
        const earlierTxid = bitcoin.Transaction.fromHex(posted.at(-1)!).getId();
        const submissions = posted.length;
        await assert.rejects(send.prepare(draft), {
          code: 'UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED', txid: earlierTxid, transactionNotBroadcast: true,
        });
        const callsBefore = calls.length;
        const ordinary = { amount: '0.0004', recipient: account.address };
        await assert.rejects(send.prepare(ordinary), {
          code: 'UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED', txid: earlierTxid, transactionNotBroadcast: true,
        });
        assert.equal(calls.slice(callsBefore).filter(call => call.includes('/api/v2/utxo/')).length, 1);
        await assert.rejects(send.prepare({ ...ordinary, amount: '0.003' }), { code: 'INSUFFICIENT_FUNDS' });
        assert.equal(posted.length, submissions);
        retryFunding = undefined;
      });
    }
    const beforeCancel = calls.length;
    active = false;
    await assert.rejects(
      send.prepare({ amount: '0.0004', recipient }),
      /CANCELLED/
    );
    assert.equal(calls.length, beforeCancel);
  } finally {
    await ring.destroy();
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('native custody combines shared-default WIF and BIP84 accounts on supported Syscoin networks and refuses unrelated registrations', async (t) => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Ambient network forbidden'); });
  const directory = await mkdtemp(join(tmpdir(), 'pali-utxo-wif-'));
  const file = join(directory, 'wallet.sqlite');
  let initialized = false;
  let storage!: SqliteWalletStorage;
  let runtime!: KeyringRuntime;
  let network = getUtxoNetwork('bitcoin');
  const endpoint = litecoinEndpoint;
  const unsupportedEndpoint = 'https://offline-zec.invalid/blockbook';
  const zec = findUtxoCoinByRegistration({ chainId: 133, slip44: 133 })!;
  const btgEndpoint = 'https://offline-btg.invalid/blockbook';
  const builtin = UTXO_NETWORKS[0]!;
  const builtinEndpoint = 'https://offline-sys-alternate.invalid/blockbook';
  const builtinReplacement = 'https://offline-sys-replacement.invalid/blockbook';
  let builtinMismatch = false;
  let holdBuiltinStatus: (() => Promise<void>) | undefined;
  const btg = findUtxoCoinByRegistration({ chainId: 156, slip44: 156 })!;
  assert.equal(zec.segwit, false);
  assert.equal(btg.segwit, true);
  assert.equal(btg.forkId, 79);
  const registration = litecoinRegistration;
  let address = '';
  let lookup = '';
  let fundingAddress = '';
  let lastExtendedKey = '';
  let holdCatalogueUpdate: (() => Promise<void>) | undefined;
  let previous = new bitcoin.Transaction();
  let confirmed = false;
  let missingSavedTransfer = false;
  const calls: string[] = [];
  const routes: string[] = [];
  const posts: string[] = [];
  const reply = (url: string, data: unknown) => {
    const response = Response.json(data);
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    assert.equal(typeof input, 'string');
    const url = String(input);
    routes.push(`${init?.method} ${url}`);
    const builtinBase = [builtinEndpoint, builtinReplacement].find(base => url.startsWith(base + '/'));
    if (builtinBase) {
      const path = url.slice(builtinBase.length);
      if (path === '/api/v2/') { calls.push(`${init?.method} ${path}`); await holdBuiltinStatus?.(); return reply(url, metadata(builtin)); }
      if (path === '/api/v2/block-index/0') { calls.push(`${init?.method} ${path}`); return reply(url, { blockHash: builtinMismatch ? 'c'.repeat(64) : builtin.genesisHash }); }
    }
    const unsupported = url.startsWith(btgEndpoint + '/') ? [btgEndpoint, btg] as const
      : url.startsWith(unsupportedEndpoint + '/') ? [unsupportedEndpoint, zec] as const : undefined;
    if (unsupported) {
      const [base, coin] = unsupported;
      const path = url.slice(base.length);
      calls.push(`${init?.method} ${path}`);
      assert.equal(init?.method, 'GET');
      if (path === '/api/v2/') return reply(url, {
        blockbook: { coin: coin.coinLabel, network: coin.coinShortcut, decimals: coin.decimals },
        backend: { chain: 'main' },
      });
      assert.equal(path, '/api/v2/block-index/0');
      return reply(url, { blockHash: coin.hashGenesisBlock });
    }
    const sourceEndpoint = builtinBase ?? network.endpoint;
    const path = url.slice(sourceEndpoint.length);
    calls.push(`${init?.method} ${path}`);
    assert(url.startsWith(sourceEndpoint));
    if (path === '/api/v2/') return reply(url, metadata(network));
    if (path === '/api/v2/block-index/0') return reply(url, { blockHash: network.genesisHash });
    if (path === `/api/v2/address/${address}?details=tokenBalances&tokens=nonzero`)
      return reply(url, { address, balance: '100000', unconfirmedBalance: '0', unconfirmedTxs: 0 });
    if (lookup !== address && path === `/api/v2/xpub/${lookup}?details=tokenBalances&tokens=nonzero`)
      return reply(url, { address: lookup, balance: '100000', unconfirmedBalance: '0', unconfirmedTxs: 0 });
    if (lookup !== address && path === `/api/v2/xpub/${lookup}?tokens=used&details=tokens`)
      return reply(url, { tokens: [] });
    if (path === '/api/v2/estimatefee/1') return reply(url, { result: '0.00001000' });
    if (path === `/api/v2/utxo/${lookup}`) return reply(url, [{
      txid: previous.getId(), vout: 0, value: '100000', address: fundingAddress, confirmations: 10,
      ...(lookup !== address && { path: `m/84'/${network.slip44}'/7'/0/4` }),
    }]);
    if (path === `/api/v2/tx/${previous.getId()}`) return reply(url, { hex: previous.toHex() });
    if (path === '/api/v2/sendtx/' && init?.method === 'POST') {
      assert.equal(typeof init.body, 'string');
      const raw = init.body as string, txid = bitcoin.Transaction.fromHex(raw).getId();
      const persisted = (await storage.recovery.readSnapshot()).records.find((row) => row.key === UTXO_SIGNED_RECORD_KEY);
      assert(persisted && persisted.value.includes(txid) && !persisted.value.includes(raw));
      posts.push(raw);
      return reply(url, { result: txid });
    }
    const latest = posts.at(-1);
    if (latest && path === `/api/v2/tx/${bitcoin.Transaction.fromHex(latest).getId()}`)
      return reply(url, missingSavedTransfer ? {} : { txid: bitcoin.Transaction.fromHex(latest).getId(), hex: latest,
        confirmations: confirmed ? 1 : 0, ...(confirmed && { blockHash: 'a'.repeat(64) }) });
    throw new Error(`Unexpected fixture route ${path}`);
  };
  const openStorage = async () => {
    const { connection } = nodeConnection(file, {
      after: async (kind, sql) => {
        if (kind === 'run' && sql.startsWith('UPDATE keyring_records SET value') && holdCatalogueUpdate) {
          const hold = holdCatalogueUpdate;
          holdCatalogueUpdate = undefined;
          await hold();
        }
      },
    });
    storage = await SqliteWalletStorage.open(connection, digest, INSTALLATION, !initialized);
    initialized = true;
    return storage;
  };
  const reader = createUtxoBalanceReader({ fetch: fetcher });
  const sdk = await loadNativeKeyringSdk();
  let interceptExport: ((key: string) => Promise<string>) | undefined;
  let exports = 0;
  const factory = createKeyringRuntimeFactory({ isAuthenticationActive: () => false, credentialPort, slhExecution: null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    openStorage,
    loadSdk: async () => ({ ...sdk, HostKeyring: class extends sdk.HostKeyring {
      constructor(...args: ConstructorParameters<typeof sdk.HostKeyring>) {
        super(...args);
        const unwrap = this.getPrivateKeyByAccountId;
        this.getPrivateKeyByAccountId = async (...input) => {
          exports++;
          const key = await unwrap(...input);
          return interceptExport ? interceptExport(key) : key;
        };
      }
    } }),
    utxoFetch: fetcher,
    readUtxoAccount: reader.readAccount,
    readUtxoBalance: reader.readBalance,
  });
  const newOwner = () => new NativeCustodyAuthority({ async open() {
    runtime = await factory.open() as KeyringRuntime;
    return runtime;
  } });
  let owner = newOwner();
  const reopenQuarantinedOwner = async () => {
    assert.equal(owner.getSnapshot().phase, 'unavailable');
    await assert.rejects(owner.unlock(), { code: 'NOT_READY' });
    await assert.rejects(owner.dispose(), { code: 'CLEANUP_FAILED' });
    owner = newOwner();
    await owner.initialize();
    await owner.unlock();
  };
  const current = () => undefined;
  const retainedPhase = async (txid: string) => {
    const { identity, records } = await storage.recovery.readSnapshot();
    const profileId = identity?.root?.profileId;
    const raw = records.find(({ key }) => key === UTXO_SIGNED_RECORD_KEY)?.value;
    if (!profileId || !raw) return undefined;
    return inspectUtxoSignedBundle(raw, profileId).entries
      .find((entry) => entry.txid === txid)?.phase;
  };
  const refreshActivity = async (txid: string, phase: 'confirmed' | 'pending' | 'submitted') => {
    const snapshot = owner.getSnapshot();
    const active = owner.getCatalogue()!.active;
    await runtime.withUtxoActivityRead(
      { accountId: active.accountId, networkId: network.id, address: snapshot.account!.address, generation: snapshot.revision },
      new AbortController().signal,
      current,
      current,
      async () => undefined,
      'page',
    );
    const deadline = Date.now() + 2000;
    let observed = await retainedPhase(txid);
    while (observed !== phase && Date.now() < deadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      observed = await retainedPhase(txid);
    }
    assert.equal(observed, phase);
  };
  const selectNetwork = () => owner.selectNetwork(network.id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, () => {});
  const selectAccount = (id: string) => owner.manageAccounts({ kind: 'select', id }, owner.getSnapshot().revision, owner.getCatalogue()!.revision);
  const removeAccount = (id: string) => owner.manageAccounts({ kind: 'remove', id }, owner.getSnapshot().revision, owner.getCatalogue()!.revision);
  const preview = (privateKey: string, utxoAddressType?: UtxoImportAddressType) => owner.previewUtxoImport(
    { privateKey, ...(utxoAddressType && { utxoAddressType }) }, owner.getSnapshot().revision, owner.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(current), current
  );
  const submit = (privateKey: string, utxoAddressType: UtxoImportAddressType | undefined, expectedAddress: string) => owner.importAccount(
    { privateKey, ...(utxoAddressType && { utxoAddressType }), expectedAddress, label: `Imported ${utxoAddressType ?? 'BIP84'}` },
    owner.getSnapshot().revision, owner.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(current)
  );
  try {
    await owner.initialize();
    await owner.importPhrase(phrase);
    assert.equal(owner.getSnapshot().phase, 'ready');
    assert.equal(owner.getSnapshot().backup, 'unconfirmed');
    assert.deepEqual(await runtime.storage.readState(), { presence: 'existing', backup: 'unconfirmed' });
    assert.equal(owner.getCatalogue()!.active.accountId, 'hd:60:0');

    const beforeUnsupported = owner.getCatalogue()!;
    const priorUnsupportedRequests = calls.length;
    for (const endpoint of [unsupportedEndpoint, btgEndpoint]) {
      const add = owner.addUtxoNetwork({ endpoint, name: '', explorer: '' },
        owner.getSnapshot().revision, beforeUnsupported.revision, new AbortController().signal);
      if (endpoint === btgEndpoint) await assert.rejects(add, { code: 'INVALID_INPUT' });
      else await assert.rejects(add);
      assert.equal(owner.getCatalogue(), beforeUnsupported);
    }
    assert.deepEqual(calls.slice(priorUnsupportedRequests), ['GET /api/v2/', 'GET /api/v2/block-index/0', 'GET /api/v2/', 'GET /api/v2/block-index/0']);
    assert.equal(owner.getCatalogue(), beforeUnsupported);
    const publicRegistration = await verifyUtxoRegistration({ endpoint: btgEndpoint, name: '', explorer: '' }, undefined,
      { fetch: fetcher, timeoutMs: 1000 }, new AbortController().signal, current);
    assert.equal(publicRegistration.symbol, 'BTG');
    assert.equal(owner.getCatalogue(), beforeUnsupported);
    await assert.rejects(owner.manageNetwork({ kind: 'add-utxo-network' }, owner.getSnapshot().revision,
      beforeUnsupported.revision), { code: 'CANCELLED' });
    assert.equal(owner.getCatalogue(), beforeUnsupported);
    network = registration;
    const savedBeforeRegistration = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY);
    await assert.rejects(owner.addUtxoNetwork({ endpoint, name: registration.name, explorer: '' },
      owner.getSnapshot().revision, beforeUnsupported.revision, new AbortController().signal));
    assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), savedBeforeRegistration);
    await owner.unlock();
    const supported = UTXO_NETWORKS.filter(candidate => candidate.slip44 === 57 || candidate.slip44 === 1);
    const beforeBuiltin = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
    const beforeBuiltinView = owner.getCatalogue()!;
    const editBuiltin = (signal = new AbortController().signal) => owner.editUtxoNetwork(builtin.id,
      { name: builtin.name, endpoint: builtinEndpoint }, owner.getSnapshot().revision, owner.getCatalogue()!.revision, signal);
    builtinMismatch = true;
    await assert.rejects(editBuiltin(), /UTXO registration does not match the selected coin/);
    builtinMismatch = false;
    assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), beforeBuiltin);
    const builtinEntered = Promise.withResolvers<void>(), builtinRelease = Promise.withResolvers<void>();
    const builtinLifetime = new AbortController();
    holdBuiltinStatus = () => { builtinEntered.resolve(); return builtinRelease.promise; };
    const cancelledBuiltin = editBuiltin(builtinLifetime.signal);
    const builtinRefused = assert.rejects(cancelledBuiltin);
    try { await builtinEntered.promise; builtinLifetime.abort(); }
    finally { builtinRelease.resolve(); holdBuiltinStatus = undefined; }
    await builtinRefused;
    assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), beforeBuiltin);
    await editBuiltin();
    const builtinSaved = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
    assert.deepEqual(builtinSaved.groups, beforeBuiltin.groups);
    assert.deepEqual(owner.getCatalogue()!.active, beforeBuiltinView.active);
    await owner.dispose(); owner = newOwner(); await owner.initialize(); await owner.unlock();
    assert.deepEqual(owner.getCatalogue()!.active, beforeBuiltinView.active);
    assert.equal(owner.getCatalogue()!.utxoNetworks.find(value => value.id === builtin.id)!.endpoint, builtinEndpoint);
    assert.equal(getUtxoSdkNetwork(owner.getCatalogue()!.utxoNetworks.find(value => value.id === builtin.id)!).url, builtinEndpoint);

    for (const target of supported) {
      network = owner.getCatalogue()!.utxoNetworks.find(value => value.id === target.id)!;
      await selectNetwork();
      const key = bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 13), { network: network.addressNetwork });
      const wif = key.toWIF();
      const cfg = getNetworkConfig(network.slip44, getUtxoSdkNetwork(network).currency);
      const versions = cfg.types.zPubType as (NonNullable<typeof cfg.types.zPubType> & {
        testnet: { vprv: string };
      }) | undefined;
      assert(versions);
      const accountNode = bitcoin.bip32.fromSeed(Buffer.alloc(32, 9), network.addressNetwork)
        .derivePath(`m/84'/${network.slip44}'/7'`);
      const zPrivate = convertExtendedKeyVersion(accountNode.toBase58(),
        network.testnet ? versions.testnet.vprv : versions.mainnet.zprv);
      const accountAddress = (change: number, index: number) => bitcoin.payments.p2wpkh({
        pubkey: accountNode.derive(change).derive(index).publicKey,
        network: network.addressNetwork,
      }).address!;
      const scripts = [...UTXO_IMPORT_TYPES, undefined];
      for (const [index, script] of scripts.entries()) {
        const options = { network: network.addressNetwork };
        const secret = script ? wif : zPrivate;
        address = !script ? accountAddress(0, 0) : (script === 'p2tr'
          ? bitcoin.payments.p2tr({ ...options, internalPubkey: key.publicKey.slice(1) })
          : bitcoin.payments[script]({ ...options, pubkey: key.publicKey })).address!;
        lookup = script ? address : convertExtendedKeyVersion(accountNode.neutered().toBase58(), network.publicKeyVersion);
        fundingAddress = script ? address : accountAddress(0, 4);
        if (script) assert.equal(findWifAddressType(address, network), script);
        const before = JSON.stringify(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY));
        const callsBefore = calls.length;
        assert.equal(await preview(secret, script), address);
        assert.equal(JSON.stringify(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY)), before);
        assert.equal(calls.length, callsBefore);
        if (target === UTXO_NETWORKS[0] && index === 0) {
          const wrongChecksum = wif.slice(0, -1) + (wif.endsWith('1') ? '2' : '1');
          await assert.rejects(preview(wrongChecksum, script), { code: 'INVALID_INPUT' });
          await assert.rejects(preview('zprv' + 'A'.repeat(107), script), { code: 'INVALID_INPUT' });
          await assert.rejects(preview('0x' + '11'.repeat(32), script), { code: 'INVALID_INPUT' });
          await assert.rejects(submit(wif, 'p2pkh', address), { code: 'INVALID_INPUT' });
          await owner.unlock();
          assert.equal(JSON.stringify(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY)), before);

          const oldContext = owner.getSnapshot().revision, oldCatalogue = owner.getCatalogue()!.revision;
          await owner.selectNetwork('syscoin-nevm', oldContext, oldCatalogue, () => {});
          await assert.rejects(owner.importAccount(
            { privateKey: wif, utxoAddressType: script, expectedAddress: address, label: 'Revoked review' },
            oldContext, oldCatalogue, new AbortController().signal, createTestPrivateAuthentication(current)
          ), { code: 'CANCELLED' });
          await selectNetwork();
        }
        if (!script) {
          lastExtendedKey = secret;
          const wrongClass = convertExtendedKeyVersion(accountNode.toBase58(),
            network.testnet ? versions.mainnet.zprv : versions.testnet.vprv);
          await assert.rejects(preview(wrongClass), { code: 'INVALID_INPUT' });
          await assert.rejects(preview(accountNode.toBase58()), { code: 'INVALID_INPUT' });
          await assert.rejects(preview(secret, 'p2pkh'), { code: 'INVALID_INPUT' });
          if (target === UTXO_NETWORKS[0]) {
            await assert.rejects(submit(secret, undefined, fundingAddress), { code: 'INVALID_INPUT' });
            await owner.unlock();
            const updated = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            holdCatalogueUpdate = () => { updated.resolve(); return release.promise; };
            const pending = submit(secret, undefined, address);
            const rejected = assert.rejects(pending, { code: 'UNAVAILABLE' });
            try {
              await Promise.race([updated.promise, pending]);
              assert.equal(holdCatalogueUpdate, undefined);
              owner.lock();
            } finally { release.resolve(); }
            await rejected;
            assert.equal(JSON.stringify(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY)), before);
            await reopenQuarantinedOwner();
            assert.equal(JSON.stringify(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY)), before);
          }
        }
        await submit(secret, script, address);
        const accountId = `imported:${network.slip44}:${index}`;
        assert.equal(owner.getCatalogue()!.active.accountId, accountId);
        assert.equal(owner.getSnapshot().account?.address, address);
        const saved = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
        const group = saved.groups.find((entry) => entry.activeNetwork.slip44 === network.slip44)!;
        assert.equal(group.accounts.Imported[index]?.xpub, lookup);
        assert.equal(owner.getCatalogue()!.accounts.find(({ id }) => id === accountId)?.utxoExtended, script ? undefined : true);
        assert.equal(saved.recovery.find((entry) => entry.identity.address === address)?.identity.slip44, network.slip44);
        assert.equal(JSON.stringify(saved).includes(secret), false);
        assert.equal(JSON.stringify(owner.getCatalogue()).includes('xprv'), false);
        const keyFlow = new HdKeyExportFlow(owner, () => runtime.keyExport && testHdKeyExportRuntime(runtime.keyExport));
        try {
          const callsBeforeReveal = calls.length;
          const shown = await keyFlow.begin();
          assert.equal(shown.privateKey, secret);
          assert.equal(shown.address, address);
          assert.equal(shown.accountId, accountId);
          assert.equal(keyFlow.isCurrent(shown.id), true);
          assert.equal(calls.length, callsBeforeReveal);
          assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), saved);
          assert.equal(JSON.stringify(owner.getSnapshot()).includes(secret), false);
          keyFlow.cancel();
          assert.equal(keyFlow.isCurrent(shown.id), false);
          if (target === UTXO_NETWORKS[0] && index === 0) {
            const beforeExport = exports;
            const catalogue = owner.getCatalogue()!;
            const scope = { authorityRevision: owner.getSnapshot().revision, catalogueRevision: catalogue.revision,
              accountId, index, address, networkId: network.id,
              registrationHash: keyExportRegistrationHash(network.id, catalogue) };
            await assert.rejects(runtime.keyExport!.readSelected({ ...scope, registrationHash: `0x${'f'.repeat(64)}` }, new AbortController().signal, current, createTestPrivateAuthentication(current)), /CANCELLED/);
            assert.equal(exports, beforeExport);
            owner.lock(); await owner.unlock();
            const beforeCredentialReads = credentialPort.secretReads;
            credentialPort.refuseNext(operationAuthenticationCancellation());
            await assert.rejects(keyFlow.begin(), /CANCELLED/);
            assert.equal(credentialPort.secretReads, beforeCredentialReads + 1);
            assert.equal(exports, beforeExport);
            assert.equal(owner.getSnapshot().phase, 'ready');

            const anotherNetwork = UTXO_NETWORKS.find((candidate) => candidate.addressNetwork.wif !== network.addressNetwork.wif)!;
            for (const forged of [
              `${wif.slice(0, -1)}${wif.endsWith('1') ? '2' : '1'}`,
              bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 14), { network: network.addressNetwork }).toWIF(),
              bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 13), { network: anotherNetwork.addressNetwork }).toWIF(),
            ]) {
              interceptExport = async () => forged;
              await assert.rejects(keyFlow.begin(), { message: 'KEY_EXPORT_UNAVAILABLE' });
              await owner.unlock();
            }
            const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
            interceptExport = async (raw) => { entered.resolve(); await release.promise; return raw; };
            const pending = keyFlow.begin();
            const rejection = assert.rejects(pending, { message: 'CANCELLED' });
            await entered.promise;
            owner.lock(); release.resolve();
            await rejection;
            interceptExport = undefined;
            await owner.unlock();
            await selectAccount(`hd:${network.slip44}:0`);
            const beforeHd = exports;
            await assert.rejects(keyFlow.begin(), {message: 'KEY_EXPORT_UNAVAILABLE'});
            assert.equal(exports, beforeHd);
            await owner.unlock();
            await selectAccount(accountId);
            assert.equal(calls.length, callsBeforeReveal);
          }
        } finally { keyFlow.dispose(); }
        if (index === 0 || !script) {
          const beforeDuplicate = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY);
          const revision = owner.getSnapshot().revision;
          await assert.rejects(preview(secret, script), { code: 'DUPLICATE_ACCOUNT' });
          assert.equal(owner.getSnapshot().revision, revision);
          assert.equal(owner.getSnapshot().phase, 'ready');
          assert.equal(owner.getCatalogue()!.active.accountId, accountId);
          assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), beforeDuplicate);
          await assert.rejects(submit(secret, script, address), { code: 'DUPLICATE_ACCOUNT' });
        }
        assert.equal((await runtime.readUtxoBalance!(network.id, address, new AbortController().signal)).confirmedUnits, '100000');

        previous = new bitcoin.Transaction();
        previous.addInput(Buffer.alloc(32, network.slip44 + index + 2), 0);
        previous.addOutput(bitcoin.address.toOutputScript(fundingAddress, network.addressNetwork), 100000n);
        const recipient = bitcoin.payments.p2wpkh({ ...options, hash: Buffer.alloc(20, 19) }).address!;
        const send = await runtime.openUtxoSend!(current);
        const max = await send.prepare({ amount: '', recipient, max: true });
        assert.equal(max.outputs.length, 1);
        assert.equal(max.outputs[0]?.address, recipient);
        assert.equal(BigInt(max.outputs[0]!.amountSatoshis) + BigInt(max.feeSatoshis), 100000n);
        const review = await send.prepare({ amount: '0.0004', recipient });
        assert.deepEqual(review.outputs[0], { address: recipient, amountSatoshis: '40000' });
        assert.equal(review.outputs[1]?.address, script ? address : accountAddress(1, 0));
        assert(BigInt(review.feeSatoshis) > 0n);
        if (target === UTXO_NETWORKS[0] && index === 0) {
          const beforePosts = posts.length, beforeReads = credentialPort.secretReads;
          for (const [refusal, message] of [
            [operationAuthenticationCancellation(), 'CANCELLED'],
            [Object.assign(Error('CREDENTIAL_UNAVAILABLE'), { code: 'CREDENTIAL_UNAVAILABLE' }), 'DEVICE_UNLOCK_UNAVAILABLE'],
          ] as const) {
            credentialPort.refuseNext(refusal);
            await assert.rejects(send.confirm(review, { method: 'device' }), { message });
            assert.equal(send.isReviewCurrent(review), true);
            assert.equal(posts.length, beforePosts);
          }
          assert.equal(credentialPort.secretReads, beforeReads + 2);
        }
        const { txid } = await send.confirm(review, { method: 'device' });
        assert.equal(send.isReviewCurrent(review), false);

        if (target === UTXO_NETWORKS[0] && index === 0) {
          const beforeRefusedEdit = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY);
          await assert.rejects(owner.editUtxoNetwork(builtin.id, { name: builtin.name, endpoint: builtinReplacement },
            owner.getSnapshot().revision, owner.getCatalogue()!.revision, new AbortController().signal),
            { code: 'UTXO_ENDPOINT_HAS_SAVED_TRANSFER' });
          assert.deepEqual(await storage.keyringStorage.get(WALLET_CATALOGUE_KEY), beforeRefusedEdit);
          await selectAccount(`hd:${network.slip44}:0`);
          await assert.rejects(removeAccount(accountId), { code: 'PENDING_TRANSFER' });
          await owner.unlock();
          assert(owner.getCatalogue()!.accounts.some((entry) => entry.id === accountId));
          await selectAccount(accountId);
        }
        await owner.dispose();
        owner = newOwner();
        await owner.initialize();
        await owner.unlock();
        assert.equal(owner.getCatalogue()!.active.accountId, accountId);
        assert.equal(owner.getSnapshot().account?.address, address);
        assert(['pending', 'submitted'].includes((await retainedPhase(txid)) ?? ''));
        confirmed = true;
        await refreshActivity(txid, 'confirmed');
        confirmed = false;
        if (target === builtin && index === scripts.length - 1) {
          const beforeReplacement = owner.getCatalogue()!;
          await owner.editUtxoNetwork(builtin.id, { name: builtin.name, endpoint: builtinReplacement },
            owner.getSnapshot().revision, beforeReplacement.revision, new AbortController().signal);
          await owner.dispose(); owner = newOwner(); await owner.initialize(); await owner.unlock();
          assert.deepEqual(owner.getCatalogue()!.active, beforeReplacement.active);
          assert.deepEqual(owner.getCatalogue()!.accounts, beforeReplacement.accounts);
          network = owner.getCatalogue()!.utxoNetworks.find(value => value.id === builtin.id)!;
          assert.equal(network.endpoint, builtinReplacement);
          const beforeStatusPosts = posts.length;
          missingSavedTransfer = true;
          const checkStart = routes.length;
          await refreshActivity(txid, 'pending');
          assert.equal(posts.length, beforeStatusPosts);
          assert.deepEqual(routes.slice(checkStart), [
            `GET ${builtinEndpoint}/api/v2/`, `GET ${builtinEndpoint}/api/v2/block-index/0`, `GET ${builtinEndpoint}/api/v2/tx/${txid}`,
          ]);
          missingSavedTransfer = false;
        }
        const laneRequests = calls.slice(callsBefore);
        assert.equal(laneRequests.some((entry) => entry.includes('/xpub/')), !script);
        assert.equal(laneRequests.some((entry) => entry.includes(secret)), false);
      }
    }
    assert.equal(posts.length, supported.length * (UTXO_IMPORT_TYPES.length + 1));
    await selectAccount(`hd:${network.slip44}:0`);
    await removeAccount(`imported:${network.slip44}:0`);
    assert.equal(owner.getCatalogue()!.accounts.some((account) => account.id === `imported:${network.slip44}:0`), false);

    const beforeReset = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
    owner.lock();
    const recovery = new NativeRecoveryCoordinator({ credentialPort, isAuthenticationActive: () => false,
      owner, async retireControllers() {}, ensureCryptoReady: async () => undefined, openStorage,
    });
    try {
      const proof = await prepareRecoveryCredential(recovery, phrase, current);
      assert.equal(await recovery.commit(proof), 'committed-locked');
    } finally {
      await recovery.dispose();
    }
    await owner.dispose();
    owner = newOwner();
    await owner.initialize();
    await owner.unlock();
    const afterReset = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
    assert.deepEqual(afterReset.recovery, beforeReset.recovery);
    for (const previousGroup of beforeReset.groups) {
      const group = afterReset.groups.find((entry) => entry.key === previousGroup.key)!;
      for (const account of Object.values(previousGroup.accounts.Imported)) {
        const restored = group.accounts.Imported[account.id]!;
        assert.equal(restored.address, account.address);
        assert.equal(restored.xpub, account.xpub);
        assert.notEqual(restored.xprv, account.xprv);
      }
    }
    const restoredId = `imported:${network.slip44}:${UTXO_IMPORT_TYPES.length}`;
    await selectAccount(restoredId);
    const keyFlow = new HdKeyExportFlow(owner, () => runtime.keyExport && testHdKeyExportRuntime(runtime.keyExport));
    try {
      const shown = await keyFlow.begin();
      assert.equal(shown.privateKey, lastExtendedKey);
      assert.equal(shown.accountId, restoredId);
    } finally { keyFlow.dispose(); }
    const beforeStatusPosts = posts.length;
    const oldRaw = posts.at(-1);
    missingSavedTransfer = true;
    const previousTxid = bitcoin.Transaction.fromHex(oldRaw!).getId();
    assert.equal(await retainedPhase(previousTxid), 'confirmed');
    await refreshActivity(previousTxid, 'pending');
    missingSavedTransfer = false;
    await refreshActivity(previousTxid, 'submitted');
    assert.equal(posts.length, beforeStatusPosts);
  } finally {
    await owner.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('verified Bitcoin testnet conflict passes the existing Syscoin testnet name through runtime and network view without writes', async (t) => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient network forbidden'); });
  const directory = await mkdtemp(join(tmpdir(), 'pali-network-conflict-'));
  const { connection } = nodeConnection(join(directory, 'wallet.sqlite'));
  const storage = await SqliteWalletStorage.open(connection, digest, INSTALLATION, true);
  const candidate = projectUtxoRegistration({ id: 'utxo:custom:' + 'bc'.repeat(16), chainId: 1, slip44: 1,
    backendChain: 'test', endpoint: 'https://bitcoin-test.invalid', name: 'Bitcoin Testnet', explorer: 'https://bitcoin-test.invalid' });
  const requests: string[] = [];
  let owner: NativeCustodyAuthority | undefined;
  try {
    const factory = createKeyringRuntimeFactory({ isAuthenticationActive: () => false, credentialPort,
      slhExecution: null, readEvmRetirement: null,
      ensureCryptoReady: async () => undefined, openStorage: async () => storage,
      loadSdk: loadNativeKeyringSdk,
      readUtxoAccount: async () => { throw Error('Registration cannot read accounts'); },
      readUtxoBalance: async () => { throw Error('Registration cannot read balances'); },
      utxoFetch: async (input, init) => {
        const url = String(input); requests.push(`${init?.method} ${url}`); assert.equal(init?.method, 'GET');
        const value = url === candidate.endpoint + '/api/v2/' ? metadata(candidate)
          : url === candidate.endpoint + '/api/v2/block-index/0' ? { blockHash: candidate.genesisHash }
          : assert.fail('Unexpected network operation');
        const response = Response.json(value); Object.defineProperty(response, 'url', { value: url }); return response;
      },
    });
    owner = new NativeCustodyAuthority(factory);
    await owner.initialize(); await owner.importPhrase(phrase);
    const before = await storage.recovery.readSnapshot();
    const catalogue = owner.getCatalogue()!;
    const existing = catalogue.utxoNetworks.find(network => network.slip44 === 1)!;
    assert.equal(existing.chainId, 5700);
    const view = createNativeNetworkView(owner, { utxoSendAvailable: true, fetch: async () => { throw Error('EVM reads forbidden'); } });
    await assert.rejects(view.addUtxo!({ endpoint: candidate.endpoint, name: candidate.name, explorer: '' },
      owner.getSnapshot().revision, catalogue.revision), (error: unknown) => {
      assert.ok(error instanceof NativeUtxoNetworkConflictError);
      assert.equal(error.code, 'UTXO_NETWORK_CONFLICT');
      assert.equal((error as { networkType?: string }).networkType, 'testnet');
      assert.equal((error as { existingNetworkName?: string }).existingNetworkName, existing.name);
      return true;
    });
    assert.equal(owner.getSnapshot().phase, 'ready');
    assert.equal(owner.getCatalogue(), catalogue);
    assert.deepEqual(await storage.recovery.readSnapshot(), before);
    assert.deepEqual(requests, [`GET ${candidate.endpoint}/api/v2/`, `GET ${candidate.endpoint}/api/v2/block-index/0`]);
  } finally { await owner?.dispose(); await storage.close().catch(() => undefined); await rm(directory, { recursive: true, force: true }); }
});

test('native P2MR creation, protected export, reimport and ordinary payment use the selected Syscoin network', async (t) => {
  const network = getUtxoNetwork('utxo:5700');
  const directory = await mkdtemp(join(tmpdir(), 'pali-native-payment-'));
  const file = join(directory, 'wallet.sqlite');
  let active = true;
  let offline = false;
  let offlineRequests = 0;
  let address = '';
  let previous: InstanceType<typeof bitcoin.Transaction> | undefined;
  let submitted: InstanceType<typeof bitcoin.Transaction> | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    if (offline) { offlineRequests++; throw new Error('Offline'); }
    const url = String(input);
    assert(url.startsWith(network.endpoint + '/'));
    const path = url.slice(network.endpoint.length);
    let body: unknown;
    if (path === '/api/v2/') {
      const status = metadata(network);
      body = { ...status, backend: { ...status.backend, blocks: 123, bestBlockHash: '2'.repeat(64),
        p2mr: { genesisHash: network.genesisHash, nextBlockHeight: 124, preparationActive: active, shrincsPaymentActive: active, paymentSignatureSuite: 'shrincs-sha256-v1' } } };
    } else if (path === '/api/v2/block-index/0') body = { blockHash: network.genesisHash };
    else if (path === '/api/v2/block-index/123') body = { blockHash: '2'.repeat(64) };
    else if (path === '/api/v2/estimatefee/1') body = { result: '0.00001000' };
    else if (path === '/api/v2/utxo/' + address && previous)
      body = [{ txid: previous.getId(), vout: 0, value: '100000', address, confirmations: 10 }];
    else if (previous && path === '/api/v2/tx/' + previous.getId()) body = { hex: previous.toHex() };
    else if (path === '/api/v2/sendtx/' && init?.method === 'POST') {
      submitted = bitcoin.Transaction.fromHex(String(init.body));
      body = { result: submitted.getId() };
    } else throw new Error('Unexpected payment fixture request ' + path);
    const response = Response.json(body);
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
  const reader = createUtxoBalanceReader({ fetch: fetcher });
  const storage = await SqliteWalletStorage.open(nodeConnection(file).connection, digest, INSTALLATION, true);
  const factory = createKeyringRuntimeFactory({ credentialPort: createTestCredentialPort(),
    runSentryCrypto: executePaymentWorker,
    ensureCryptoReady: async () => undefined, openStorage: async () => storage, loadSdk: loadNativeKeyringSdk,
    slhExecution: null, readEvmRetirement: null,
    isAuthenticationActive: () => false, utxoFetch: fetcher, readUtxoAccount: reader.readAccount, readUtxoBalance: reader.readBalance });
  let runtime!: KeyringRuntime;
  const owner = new NativeCustodyAuthority({ async open() { runtime = await factory.open() as KeyringRuntime; return runtime; } });
  t.after(async () => { await owner.dispose(); await rm(directory, { recursive: true, force: true }); });
  const check = () => undefined;
  await owner.initialize();
  await owner.importPhrase('abandon '.repeat(23) + 'art');
  await owner.selectNetwork(network.id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, check);
  const manage = (request: Parameters<typeof owner.manageAccounts>[0]) => owner.manageAccounts(
    request, owner.getSnapshot().revision, owner.getCatalogue()!.revision);
  await manage({ kind: 'create-p2mr', label: 'Payment' });
  address = owner.getSnapshot().account!.address;
  assert.match(address, /^tsys1z/);
  const id = owner.getCatalogue()!.active.accountId;
  const paymentCommitmentFor = async (accountId: string) =>
    (await runtime.openConnectionHost()).context().accounts.find(account => account.id === accountId)?.paymentCommitment;
  const paymentCommitment = await paymentCommitmentFor(id);
  assert.match(paymentCommitment!, /^[0-9a-f]{64}$/);
  const flow = new HdKeyExportFlow(owner, () => runtime.keyExport && testHdKeyExportRuntime(runtime.keyExport));
  const revealed = await flow.begin();
  assert.match(revealed.privateKey, /^syspqkey2:5350514b020208[0-9a-f]{232}$/);
  assert.equal(revealed.address, address);
  flow.dispose();
  assert(!JSON.stringify(await storage.recovery.readSnapshot()).includes(revealed.privateKey));
  await manage({ kind: 'select', id: 'hd:1:0' });
  await manage({ kind: 'remove', id });
  const preview = () => owner.previewUtxoImport({ privateKey: revealed.privateKey }, owner.getSnapshot().revision,
    owner.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(check), check);
  active = false;
  offline = true;
  assert.equal(await preview(), address);
  await owner.importAccount({ privateKey: revealed.privateKey, label: 'Restored payment', expectedAddress: address },
    owner.getSnapshot().revision, owner.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(check));
  assert.equal(offlineRequests, 0);
  offline = false;
  active = true;
  assert.equal(owner.getSnapshot().account!.address, address);
  assert.equal(await paymentCommitmentFor(owner.getCatalogue()!.active.accountId), paymentCommitment);
  previous = new bitcoin.Transaction();
  previous.addInput(Buffer.alloc(32, 19), 0);
  previous.addOutput(bitcoin.address.toOutputScript(address, network.addressNetwork), 100000n);
  const recipient = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 7), network: network.addressNetwork }).address!;
  const send = await runtime.openUtxoSend!(check);
  const quote = () => send.prepare({ amount: '0.0004', recipient });
  const review = await quote();
  assert.equal(review.outputs[0]?.address, recipient);
  assert.equal(review.outputs[1]?.address, address);
  active = false;
  await assert.rejects(send.confirm(review, { method: 'device' }));
  assert.equal(submitted, undefined);
  active = true;
  const next = await quote();
  const result = await send.confirm(next, { method: 'device' });
  const signed = submitted as InstanceType<typeof bitcoin.Transaction> | undefined;
  assert(signed);
  assert.equal(result.txid, signed.getId());
  assert.deepEqual(signed.ins[0]!.witness.map((item: Uint8Array) => item.length), [5777, 48, 68, 33]);
  assert(BigInt(next.feeSatoshis) >= BigInt(signed.virtualSize()), `fee ${next.feeSatoshis}, signed vsize ${signed.virtualSize()}`);
});

for (const networkId of ['syscoin', 'utxo:5700'] as const)
test(`${networkId} mobile Send restores statelessly and binds confirmed change to its originating wallet`, async t => {
  const network = getUtxoNetwork(networkId), check = () => {};
  const tip = '2'.repeat(64);
  let indexedTip = tip;
  const directory = await mkdtemp(join(tmpdir(), 'pali-native-hd-payment-'));
  let file = join(directory, 'wallet.sqlite');
  // The installation store survives closing the wallet and erasing the separate vault.
  const store = (name: string) => {
    const {database} = nodeConnection(join(directory, name + '.sqlite'));
    database.exec('CREATE TABLE IF NOT EXISTS slots(id TEXT PRIMARY KEY, value TEXT NOT NULL)');
    t.after(() => database.close());
    return { async update(key: string, decide: (old: unknown) => string | undefined) {
      const old = database.prepare('SELECT value FROM slots WHERE id=?').get(key)?.value;
      const next = decide(old);
      if (next === undefined) return false;
      database.prepare('INSERT OR REPLACE INTO slots VALUES(?,?)').run(key,next);
      return true;
    } };
  };
  const compactPaymentStore = store('compact'), paymentWatchStore = store('public');
  let change: InstanceType<typeof bitcoin.Transaction> | undefined;
  let changeAddress = '';
  let confirmedChangeIndex = 1;
  let canonicalHash = tip;
  let refund: InstanceType<typeof bitcoin.Transaction> | undefined;
  const confirmations = 2;
  let interruptAfterSign = false;
  let interruptedBytes = 0;
  let refuseNextReplacementWitness = false;
  let workerCalls = 0;
  let active = false;
  let rows: {path: string; address: string; value: string; vout: number; confirmations: number; txid: string}[] = [];
  let external: InstanceType<typeof bitcoin.Transaction> | undefined;
  let initial = '', previous: InstanceType<typeof bitcoin.Transaction> | undefined;
  const usageReads: string[] = [];
  const windowReads: string[] = [];
  let signed: InstanceType<typeof bitcoin.Transaction> | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const parts = url.pathname.split('/');
    const method = parts[3], id = decodeURIComponent(parts[4] ?? '');
    const status = metadata(network);
    let body: unknown;
    if (url.pathname === '/api/v2/') body = { ...status, backend: { ...status.backend, blocks: 123, bestBlockHash: tip,
      p2mr: {genesisHash: network.genesisHash, nextBlockHeight: 124, preparationActive: true,
        shrincsPaymentActive: active, paymentSignatureSuite: 'shrincs-sha256-v1'} } };
    else if (method === 'block-index') body = {blockHash: id === '0' ? network.genesisHash : id === '122' ? canonicalHash : indexedTip};
    else if ((method === 'xpub' || method === 'address') && url.searchParams.get('details') === 'txids') {
      if (method === 'xpub' && url.searchParams.get('page') === '1') windowReads.push(id);
      const txids = id === initial ? [...(change ? [change.getId()] : []), ...(previous ? [previous.getId()] : [])] :
        id === changeAddress && change ? [change.getId(), ...(refund ? [refund.getId()] : [])] : [];
      body = { address: id, balance: id === initial ? String(rows.length * 100000) : '0', unconfirmedBalance: '0',
        ...(url.searchParams.get('tokens') === 'used' && { tokens: id === initial ? rows.map(r => ({path:r.path,name:r.address,transfers:1})) : [] }),
        page: 1, totalPages: 1, txids, txs: txids.length, unconfirmedTxs: 0 };
    }
    else if (method === 'xpub') {
      usageReads.push(id);
      body = {address: id, tokens: id === initial ? rows.map(r=>({path:r.path,name:r.address,transfers:1})) : []};
    }
    else if (method === 'utxo') body = id === initial ? rows : id === changeAddress && change ?
      (refund ? [{txid: refund.getId(), vout: 0, value: String(refund.outs[0]!.value), address: id, height: 122, confirmations}] :
        [{txid: change.getId(), vout: confirmedChangeIndex, value: String(change.outs[confirmedChangeIndex]!.value), address: id, height: 122, confirmations}]) : [];
    else if (method === 'estimatefee') body = {result:'0.00001000'};
    else if (method === 'tx' && id === signed?.getId()) body = {txid:id,hex:signed!.toHex(),confirmations:0};
    else if (method === 'tx' && id === previous?.getId()) body = {txid:id, hex: previous!.toHex(), confirmations:10, blockHeight:114, blockHash:tip};
    else if (method === 'tx' && external && id === external.getId())
      body = {txid:id, hex: external.toHex(), confirmations:10, blockHeight:114, blockHash:tip};
    else if (method === 'tx' && refund && id === refund.getId())
      body = {txid:id, hex: refund.toHex(), confirmations, blockHeight:122, blockHash:canonicalHash};
    else if (method === 'tx' && change && id === change.getId())
      body = {txid:id, hex: change.toHex(), confirmations, blockHeight:122, blockHash:tip};
    else if (method === 'sendtx' && init?.method === 'POST') {
      signed = bitcoin.Transaction.fromHex(String(init.body)); body = {result:signed.getId()};
    } else throw Error('Unexpected payment route '+method);
    const response=Response.json(body); Object.defineProperty(response,'url',{value:url.href}); return response;
  };
  const credentialPort = createTestCredentialPort();
  const reader = createUtxoBalanceReader({fetch: fetcher});
  let runtime!: KeyringRuntime;
  const open = () => new NativeCustodyAuthority({ async open() {
    const storage = await SqliteWalletStorage.open(nodeConnection(file).connection, digest, INSTALLATION, true);
    const factory = createKeyringRuntimeFactory({credentialPort, compactPaymentStore, paymentWatchStore, async runSentryCrypto<T extends SentryCryptoResult>(job: SentryCryptoJob, guard: () => void) {
      guard();
      workerCalls++;
      const result = await executePaymentWorker<T>(job);
      guard();
      if (refuseNextReplacementWitness && job.type === 'verifyRegtestShrincsPayment') {
        refuseNextReplacementWitness = false;
        return {...result,verified:false};
      }
      if (interruptAfterSign && job.type === 'signRegtestShrincsPayment') {
        interruptAfterSign = false;
        assert('signature' in result && typeof result.signature === 'string');
        interruptedBytes = result.signature.length / 2;
        throw Error('Signing worker interrupted after signing');
      }
      return result;
    },
      ensureCryptoReady: async () => {}, openStorage: async () => storage, loadSdk: loadNativeKeyringSdk,
      slhExecution:null, readEvmRetirement:null, isAuthenticationActive:()=>false,utxoFetch:fetcher,
      readUtxoAccount:reader.readAccount,readUtxoBalance:reader.readBalance});
    runtime = await factory.open() as KeyringRuntime; return runtime;
  }});
  let owner=open();
  t.after(async()=>{ await owner.dispose(); await rm(directory,{recursive:true,force:true}); });
  await owner.initialize(); await owner.importPhrase(phrase);
  await owner.selectNetwork(network.id,owner.getSnapshot().revision,owner.getCatalogue()!.revision,check);
  assert.equal(owner.getSnapshot().account?.address,'');
  const accountId=owner.getCatalogue()!.active.accountId;
  const activate = () => owner.manageAccounts({kind:'refresh-payment',id:accountId},owner.getSnapshot().revision,owner.getCatalogue()!.revision);
  active=true;
  indexedTip = '3'.repeat(64);
  await assert.rejects(activate());
  await owner.dispose();
  owner=open(); await owner.initialize(); await owner.unlock();
  assert.equal(owner.getSnapshot().account?.address,'');
  indexedTip = tip;
  await activate();
  const address=owner.getSnapshot().account!.address;
  assert(address.startsWith(network.addressNetwork.bech32 + '1z'));
  await owner.dispose(); owner=open(); await owner.initialize(); await owner.unlock();
  assert.equal(owner.getSnapshot().account!.address,address);
  const activationCalls = workerCalls;
  assert(activationCalls > 0);
  await activate();
  assert.equal(workerCalls, activationCalls, 'refresh must reuse the full approved lookahead after reopen');
  assert.equal(owner.getSnapshot().account!.address,address);
  const connection = await runtime.openConnectionHost();
  const account = connection.context().accounts.find(a => a.id === accountId)!;
  initial=account.xpub!;
  const {parsePaymentWindow}=await import('@sidhujag/sysweb3-sentry/payment-window');
  const page=parsePaymentWindow(initial,network.genesisHash,network.addressNetwork.bech32);
  previous=new bitcoin.Transaction(); previous.addInput(Buffer.alloc(32,19),0);
  for(const child of [page.receive[0]!,page.change[0]!]) previous.addOutput(bitcoin.address.toOutputScript(child.address,network.addressNetwork),100000n);
  rows=[page.receive[0]!,page.change[0]!].map((child,i)=>({txid:previous!.getId(),vout:i,value:'100000',address:child.address,path:'p2mr/'+i+'/0',confirmations:10}));
  const signal=new AbortController().signal;
  usageReads.length = 0;
  windowReads.length = 0;
  const balance=await runtime.readUtxoBalance!(network.id,address,signal);
  assert.deepEqual(usageReads, []);
  assert.equal(windowReads.length, 2);
  assert(windowReads.includes(initial));
  assert.equal(windowReads.length, new Set(windowReads).size);
  assert.equal(balance.confirmedUnits,'200000');

  await t.test('a dapp can fund from the approved anchor without receiving the payment window', async () => {
    const syscoin = createNativeDappSyscoinHost({ source: owner, fetch: fetcher,
      async readPublic() { throw Error('Unexpected public key read'); } });
    const read = (method: string) => syscoin.read(normalizeDappSyscoinRead(method, []), account, signal, check);
    const registration = await read('sys_getNetwork') as { genesisHash: string };
    assert.equal(registration.genesisHash, network.genesisHash);
    active = false;
    await assert.rejects(syscoin.assertPaymentPublication!(address, signal, check));
    active = true;
    await syscoin.assertPaymentPublication!(address, signal, check);
    const { paymentP2MRRootFromCommitment } = await import('@sidhujag/sysweb3-sentry/p2mr');
    assert.equal(paymentP2MRRootFromCommitment(network.genesisHash, account.paymentCommitment!), page.receive[0]!.root);
    for (const method of ['sys_getAccount', 'wallet_getAccount']) {
      assert.deepEqual(await read(method), { id: account.index, label: account.label, address,
        paymentCommitment: account.paymentCommitment, paymentFundingAddress: address, paymentSignatureSuite: 'shrincs-sha256-v1' });
    }
    assert.equal(await read('sys_getPublicKey'), null);
    for (const unavailable of [{ ...account, hasPublicPaymentSigner: undefined }, { ...account, address: page.change[0]!.address }]) {
      const response = await syscoin.read(normalizeDappSyscoinRead('wallet_getAccount', []), unavailable, signal, check);
      assert.deepEqual(response, { id: account.index, label: account.label, address: unavailable.address });
    }
    const softwarePsbtHandoff = {
      id: 'software-fixture', expiresAt: Number.MAX_SAFE_INTEGER, isSuspended: () => false,
      beforeSuiteOpen() { throw Error('Unexpected hardware handoff'); },
      beforeSignature() { throw Error('Unexpected hardware signature'); },
    };
    const prepare = (from: string) => {
      external = new bitcoin.Transaction();
      external.addInput(Buffer.alloc(32, 23), 0);
      const script = bitcoin.address.toOutputScript(from, network.addressNetwork);
      external.addOutput(script, 100000n);
      const psbt = new bitcoin.Psbt({ network: network.addressNetwork });
      psbt.addInput({ hash: external.getId(), index: 0, witnessUtxo: { script, value: 100000n } });
      psbt.addUnknownKeyValToInput(0, { key: Buffer.from('address'), value: Buffer.from(from) });
      psbt.addOutput({ script: bitcoin.address.toOutputScript(address, network.addressNetwork), value: 90000n });
      return runtime.prepareConnectionPsbt({ method: 'sys_sign', origin: 'https://bridge.example', psbt: PsbtUtils.toPali(psbt) },
        signal, check, softwarePsbtHandoff, createTestPrivateAuthentication(check));
    };
    const other = await prepare(page.change[0]!.address);
    try { await assert.rejects(other.approve(), { code: 'UTXO_SOFTWARE_SPEND_UNSUPPORTED' }); }
    finally { other.dispose(); }
    const ordinary = bitcoin.payments.p2wpkh({hash: Buffer.alloc(20, 9), network: network.addressNetwork}).address!;
    const legacy = await prepare(ordinary);
    try { await assert.rejects(legacy.approve(), /PSBT_UNEXPECTED_FUNDING_ADDRESS/); }
    finally { legacy.dispose(); }
    const review = await prepare(address);
    try {
      assert.equal(review.review.feeSatoshis, '10000');
      const result = await review.approve();
      assert('psbt' in result);
      const tx = PsbtUtils.fromPali(result, getUtxoSdkNetwork(network)).extractTransaction();
      assert.equal(tx.ins[0]!.witness[0]!.length, 5777);
      assert.equal(signed, undefined);
    } finally { review.dispose(); }
  });
  const next=await runtime.readConnectionUtxoPublic('issueReceivingAddress',{accountId,xpub:initial},false,signal,check);
  assert.notEqual(next,address);
  const send=await runtime.openUtxoSend!(check);
  const recipient=bitcoin.payments.p2wpkh({hash:Buffer.alloc(20,7),network:network.addressNetwork}).address!;
  assert.equal(send.supportsCompactPayment, true);
  const review=await send.prepare({amount:'0.0015',recipient});
  assert.equal(review.mayUseCompactSignature, undefined);
  assert.equal(review.outputs[0]?.address,recipient);
  assert(!page.change.some(c=>c.address===review.outputs[1]?.address));
  const result=await send.confirm(review,{method:'device'});
  assert.equal(result.txid,signed!.getId());
  assert.deepEqual(signed!.ins.map((input: {witness: Uint8Array[]})=>input.witness[0]!.length),[5777,5777]);
  change = signed!;
  changeAddress = review.outputs[1]!.address;
  assert.equal(change.outs.length,3);
  assert.equal(Buffer.from(change.outs[2]!.script).subarray(2,6).toString(), 'PSR1');
  assert.equal(change.outs[2]!.value,0n);
  rows = [];
  const original = file;
  // Initialize the same phrase in a new vault on the same device, retaining every compact grant.
  if (networkId === 'syscoin') {
    await owner.dispose();
    file = join(directory, 'reprovisioned.sqlite');
    owner=open(); await owner.initialize(); await owner.importPhrase(phrase);
    await owner.selectNetwork(network.id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, check);
    await activate();
    assert.equal(owner.getSnapshot().account!.address,address);
    assert.equal((await runtime.readUtxoBalance!(network.id,address,signal)).confirmedUnits, String(change.outs[1]!.value));
    const restored = await runtime.openUtxoSend!(check);
    const review = await restored.prepare({amount:'0.0002',recipient});
    await restored.confirm(review,{method:'device'});
    assert.equal(signed!.ins[0]!.witness[0]!.length,5777);
    file = original;
  }
  await owner.dispose(); owner=open(); await owner.initialize(); await owner.unlock();
  const reads = credentialPort.secretReads;
  assert.equal((await runtime.readUtxoBalance!(network.id,address,signal)).confirmedUnits, String(change.outs[1]!.value));
  const historyAddresses = await runtime.withUtxoActivityRead(
    {accountId, networkId:network.id, address, generation:owner.getSnapshot().revision}, signal, check, check,
    (source, signal, current) => source.readPaymentSuccessorAddresses!(signal,current));
  assert.deepEqual(historyAddresses,[changeAddress]);
  assert.equal(credentialPort.secretReads,reads);
  const spend = await runtime.openUtxoSend!(check);
  const payment = await spend.prepare({amount:'0.0002',recipient,rbf:networkId === 'syscoin'});
  assert.equal(payment.mayUseCompactSignature, true);
  if (networkId === 'utxo:5700') {
    canonicalHash = 'a'.repeat(64);
    interruptAfterSign = true;
    await assert.rejects(spend.confirm(payment,{method:'device'}));
    assert.equal(interruptedBytes,5777);
    canonicalHash = tip;
    const retry = await spend.prepare({amount:'0.00019',recipient});
    await spend.confirm(retry,{method:'device'});
  } else await spend.confirm(payment,{method:'device'});
  assert.equal(signed!.ins.length,1);
  assert.equal(signed!.ins[0]!.index,1);
  assert.equal(signed!.ins[0]!.witness[0]!.length,networkId === 'syscoin' ? 548 : 5777);
  if (networkId === 'syscoin') {
    const compactOriginal = signed!;
    const totalOutputs = compactOriginal.outs.reduce((sum: bigint, output: { value: bigint }) => sum + output.value, 0n);
    assert.equal(change.outs[1]!.value - totalOutputs, BigInt(payment.feeSatoshis));
    const speedUp = {txid:compactOriginal.getId(),mode:'speed-up' as const};
    await owner.dispose(); owner=open(); await owner.initialize(); await owner.unlock();
    const replace = await runtime.openUtxoSend!(check);
    const initial = await replace.prepareReplacement(speedUp,{kind:'automatic'});
    refuseNextReplacementWitness = true;
    await assert.rejects(replace.confirm(initial,{method:'device'}));
    assert.equal(refuseNextReplacementWitness,false);
    assert.equal(signed!.getId(),compactOriginal.getId());
    const verified = await replace.prepareReplacement(speedUp,{kind:'automatic'});
    await replace.confirm(verified,{method:'device'});
    assert.equal(signed!.ins.length,1);
    assert.equal(signed!.ins[0]!.witness[0]!.length,5777);
    assert.equal(Buffer.from(signed!.ins[0]!.hash).reverse().toString('hex'),change.getId());
    assert.equal(signed!.ins[0]!.index,1);
    assert.equal(signed!.outs[0]!.value,compactOriginal.outs[0]!.value);
    assert.notDeepEqual(signed!.outs[1]!.script,compactOriginal.outs[1]!.script);
    refund = new bitcoin.Transaction();
    refund.addInput(Buffer.alloc(32, 91), 7);
    const refundValue = 15_000_000n;
    refund.addOutput(change.outs[1]!.script, refundValue);
    await owner.dispose();
    file = join(directory, 'refund-recovery.sqlite');
    owner = open(); await owner.initialize(); await owner.importPhrase(phrase);
    await owner.selectNetwork(network.id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, check);
    await activate();
    assert.equal((await runtime.readUtxoBalance!(network.id, address, signal)).confirmedUnits, String(refundValue));
    const recovered = await runtime.openUtxoSend!(check);
    const refundReview = await recovered.prepare({amount:'0.0003', recipient, rbf:true});
    assert.equal(refundReview.mayUseCompactSignature, undefined);
    await recovered.confirm(refundReview, {method:'device'});
    assert.equal(signed!.ins.length, 1);
    assert.equal(Buffer.from(signed!.ins[0]!.hash).reverse().toString('hex'), refund.getId());
    assert.equal(signed!.ins[0]!.index, 0);
    assert.equal(signed!.ins[0]!.witness[0]!.length, 5777);
    assert.equal(signed!.outs[0]!.value, 30000n);
    assert.equal(refundValue - signed!.outs[0]!.value - signed!.outs[1]!.value, BigInt(refundReview.feeSatoshis));
    const first = signed!;
    assert.deepEqual(await recovered.availableReplacements(first.getId(), check), ['speed-up','cancel']);
    for (const mode of ['speed-up', 'cancel'] as const) {
      const parent = signed!;
      const fresh = await recovered.prepareReplacement({txid:parent.getId(), mode}, {kind:'automatic'});
      assert.equal(fresh.signsP2MRInputs,true);
      assert.equal(fresh.mayUseCompactSignature, undefined);
      assert.equal(fresh.outputs.length,mode === 'cancel' ? 1 : 2);
      if (mode === 'speed-up') assert.deepEqual(fresh.outputs[0], refundReview.outputs[0]);
      const index = mode === 'cancel' ? 0 : 1;
      const before = bitcoin.address.fromOutputScript(parent.outs[1]!.script,network.addressNetwork);
      assert.notEqual(fresh.outputs[index]!.address,before);
      const result = await recovered.confirm(fresh,{method:'device'});
      assert.equal(signed!.getId(),result.txid);
      assert.equal(signed!.ins.length,1);
      assert.equal(signed!.ins[0]!.witness[0]!.length,5777);
      assert.equal(Buffer.from(signed!.ins[0]!.hash).reverse().toString('hex'),refund.getId());
      assert.equal(signed!.ins[0]!.index,0);
      assert.equal(Buffer.from(signed!.outs.at(-1)!.script).subarray(2,6).toString(),'PSR1');
      assert.equal(Buffer.from(signed!.outs.at(-1)!.script).readUInt32LE(6),index);
      assert.equal(refundValue - signed!.outs.reduce((sum: bigint,item: {value:bigint})=>sum+item.value,0n), BigInt(fresh.feeSatoshis));
    }
    // A confirmed cancellation returns all remaining funds to its fresh vout 0.
    change = signed!; signed = undefined; refund = undefined; previous = undefined;
    confirmedChangeIndex = 0;
    changeAddress = bitcoin.address.fromOutputScript(change.outs[0]!.script,network.addressNetwork);
    await owner.dispose(); owner=open(); await owner.initialize(); await owner.unlock();
    const afterCancel = await runtime.openUtxoSend!(check);
    // A full-size quote at 1,100 sat/vB would exceed 5,000 sat/vB after compact signing.
    await assert.rejects(afterCancel.prepare({
      amount: '0.0002', recipient, feeChoice: { kind: 'custom', satPerVbyte: '1100' },
    }), { code: 'UTXO_FEE_RATE_EXCEEDED' });
    assert.equal(signed, undefined);
    const next = await afterCancel.prepare({amount:'0.0002',recipient});
    await afterCancel.confirm(next,{method:'device'});
    assert.equal(Buffer.from(signed!.ins[0]!.hash).reverse().toString('hex'),change.getId());
    assert.equal(signed!.ins[0]!.index,0);
    assert.equal(signed!.ins[0]!.witness[0]!.length,548);
    return;
  }
  const issuedReceive = new Set([next]), issuedChange = new Set([review.outputs[1]!.address]);
  for (let i = 0; i < 41; i++) {
    const receive = await runtime.readConnectionUtxoPublic('issueReceivingAddress',{accountId,xpub:initial},false,signal,check);
    const change = await runtime.readConnectionUtxoPublic('getChangeAddress',{accountId,xpub:initial},true,signal,check);
    assert(!issuedReceive.has(receive)); assert(!issuedChange.has(change)); issuedReceive.add(receive); issuedChange.add(change);
  }
  await owner.dispose(); owner=open(); await owner.initialize(); await owner.unlock();
  assert.equal(owner.getCatalogue()!.active.accountId,accountId);
  const freshReceive = await runtime.readConnectionUtxoPublic('issueReceivingAddress',{accountId,xpub:initial},false,signal,check);
  const freshChange = await runtime.readConnectionUtxoPublic('getChangeAddress',{accountId,xpub:initial},true,signal,check);
  assert(!issuedReceive.has(freshReceive)); assert(!issuedChange.has(freshChange));
});

test('legacy SYS recovery uses the original BIP84 index and survives offline password recovery', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pali-native-legacy-sys-'));
  const file = join(directory, 'wallet.sqlite');
  const network = getUtxoNetwork('utxo:5700');
  const check = () => {};
  const credential = createTestCredentialPort();
  const openStorage = () => SqliteWalletStorage.open(nodeConnection(file).connection, digest, INSTALLATION, true);
  let requests = 0;
  const factory = createKeyringRuntimeFactory({
    credentialPort: credential, ensureCryptoReady: async () => {}, openStorage, loadSdk: loadNativeKeyringSdk,
    slhExecution: null, readEvmRetirement: null, isAuthenticationActive: () => false,
    utxoFetch: async () => { requests++; throw Error('Recovery is offline'); },
  });
  const open = () => new NativeCustodyAuthority(factory);
  let owner = open();
  t.after(async () => { await owner.dispose(); await rm(directory, {recursive:true,force:true}); });
  const restore = (index:number) => owner.manageAccounts({kind:'restore-legacy-syscoin',index,label:'Recovered SYS ' + index},
    owner.getSnapshot().revision,owner.getCatalogue()!.revision);
  const address = (index:number) => bitcoin.payments.p2wpkh({
    network:network.addressNetwork,
    pubkey:Buffer.from(HDNodeWallet.fromPhrase(phrase,undefined,`m/84'/1'/${index}'/0/0`).publicKey.slice(2),'hex'),
  }).address!;
  await owner.initialize(); await owner.importPhrase(phrase);
  await owner.selectNetwork(network.id,owner.getSnapshot().revision,owner.getCatalogue()!.revision,check);
  const original = owner.getCatalogue()!;
  await assert.rejects(restore(0x80000000),{code:'INVALID_INPUT'});
  credential.refuseNext(operationAuthenticationCancellation());
  await assert.rejects(restore(0),{code:'CANCELLED'});
  assert.equal(owner.getCatalogue()!.revision,original.revision);
  for (const index of [0,7]) {
    await restore(index);
    assert.equal(owner.getSnapshot().account!.address,address(index));
  }
  const selected = owner.getCatalogue()!.active.accountId;
  assert.equal(selected,'imported:1:1');
  assert(owner.getCatalogue()!.accounts.some(item => item.id === original.active.accountId));
  await assert.rejects(restore(7),{code:'DUPLICATE_ACCOUNT'});
  await owner.unlock();
  owner.lock();
  const recovery = new NativeRecoveryCoordinator({credentialPort:credential,isAuthenticationActive:()=>false,
    owner,async retireControllers(){},ensureCryptoReady:async()=>{},openStorage});
  try {
    const proof = await prepareRecoveryCredential(recovery,phrase,check);
    assert.equal(await recovery.commit(proof),'committed-locked');
  } finally { await recovery.dispose(); }
  await owner.dispose(); owner = open(); await owner.initialize(); await owner.unlock();
  assert.equal(owner.getCatalogue()!.active.accountId,selected);
  assert.equal(owner.getSnapshot().account!.address,address(7));
  const storage = await openStorage();
  try {
    const saved = await storage.keyringStorage.get(WALLET_CATALOGUE_KEY) as NativeAccountRecord;
    const group = saved.groups.find(group => group.activeNetwork.chainId === network.chainId)!;
    assert.equal(group.accounts.Imported[0]?.legacySyscoinDerivationIndex,0);
    assert.equal(group.accounts.Imported[1]?.legacySyscoinDerivationIndex,7);
    assert.equal(saved.recovery.length,0);
  } finally { await storage.close(); }
  assert.equal(requests,0);
});
