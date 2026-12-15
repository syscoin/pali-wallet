import { walletUiFixture } from './walletUiFixture.ts';
import * as nativeWalletReads from '../src/custody/dappWalletReads.ts';
import * as dappWalletReads from '../../../source/shared/dappWalletReads.ts';
import * as erc20 from '../../../source/shared/erc20.ts';
import * as sptInventory from '../../../source/shared/sptInventory.ts';
import { assertSynchronousEvmFeeGuard } from '../../../source/shared/evmFeeGuard.ts';
import * as credentialPlatform from '../src/platform/credentialPort.ts';
import { createTestCredentialPort } from './fixtures/credential.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createTrezorSessions } from '../src/hardware/trezorSessions.ts';
import { createSecurityTestFixture } from './idleComponentFixture.ts';
import {
  createNativeHttpFetch,
  type WalletHttpFetch,
} from '../src/platform/httpPolicy.ts';
import { createBalanceReader } from '../src/platformRpc.ts';
import { ActivityExplorerReader } from '../src/activity/explorerReader.ts';
import { createActivityScope } from '../src/activity/types.ts';
import { getUtxoNetwork, hasUtxoEndpointOverride } from '../src/core/utxoNetworks.ts';
import { bindRegtestShrincsPublicKey } from '../../../source/wallet/p2mrPaymentSigner.ts';
import { createOwnedUtxoBlockbookRead } from '../../../source/wallet/utxoBlockbookReads.ts';
import { p2mrPaymentNetwork } from '../../../source/utils/syscoinPsbtReview.ts';
import { exactUtxoResponseFetch } from '../src/core/utxoReadSession.ts';
import { NativeTransfers } from '../src/custody/transfers.ts';
import { CustodyOperationError } from '../src/custody/authority.ts';
import * as privateAuthentication from '../src/custody/privateAuthentication.ts';
import type { CustodySnapshot } from '../src/custody/types.ts';
import { createNativeNetworkView } from '../src/custody/networkView.ts';
import { createNativeDappControlHost } from '../src/custody/dappControl.ts';
import { NATIVE_NETWORKS } from '../src/custody/networkContext.ts';
import type { NativeWalletCatalogueSnapshot } from '../src/custody/walletCatalogue.ts';
import { normalizeDappWalletControl } from '../../../source/shared/dappWalletControl.ts';
const require = createRequire(import.meta.url);
const read = (path: string) =>
  readFileSync(new NodeURL(path, import.meta.url), 'utf8');
function evaluate(
  path: string,
  dependencies: Record<string, unknown>,
  globals: Record<string, unknown> = {}
) {
  const module = { exports: {} as any };
  const source = ts.transpileModule(read(path), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  runInNewContext(source, {
    module,
    exports: module.exports,
    require(name: string) { const walletUi = walletUiFixture(name, dependencies); if (walletUi) return walletUi;
      assert(Object.hasOwn(dependencies, name), `unexpected import ${name}`);
      return dependencies[name];
    },
    Headers,
    Request,
    Response,
    TextEncoder,
    TextDecoder,
    URLSearchParams,
    Blob,
    FormData,
    ReadableStream,
    AbortController,
    console,
    ...globals,
  });
  return module.exports;
}

/** Execute installed Expo fetch/normalizers with only the native bridge substituted. */
function expoFixture() {
  const calls: { url: string; init: any; body: Uint8Array | null }[] = [];
  let cancelled = 0;
  class ResponseStub {
    aborted = false;
    abort() {
      this.aborted = true;
    }
  }
  class RequestStub {
    async start(url: string, init: unknown, body: Uint8Array | null) {
      calls.push({ url, init, body });
    }
    cancel() {
      cancelled++;
    }
  }
  const utils = evaluate(
    '../node_modules/expo/src/winter/fetch/RequestUtils.ts',
    {
      '../../utils/blobUtils': {
        blobToArrayBufferAsync: () => assert.fail('unexpected blob'),
      },
      './convertFormData': {
        convertFormDataAsync: () => assert.fail('unexpected form'),
      },
    }
  );
  const errors = evaluate(
    '../node_modules/expo/src/winter/fetch/FetchErrors.ts',
    {}
  );
  const actual = evaluate('../node_modules/expo/src/winter/fetch/fetch.ts', {
    './ExpoFetchModule': { ExpoFetchModule: { NativeRequest: RequestStub } },
    './FetchResponse': { FetchResponse: ResponseStub },
    './RequestUtils': utils,
    './FetchErrors': errors,
  });
  const native = evaluate('../src/platform/http.native.ts', {
    'expo/fetch': actual,
    './httpPolicy.ts': { createNativeHttpFetch },
  });
  return {
    calls,
    fetch: native.walletFetch as WalletHttpFetch,
    cancelled: () => cancelled,
  };
}

test('installed RN Request rewrites GET and drops redirect policy; native Expo forwards exact URL and policy', async () => {
  const polyfill = require('whatwg-fetch');
  const url =
    'https://public.example/api/address/0x1111111111111111111111111111111111111111?details=basic';
  const legacy = new polyfill.Request(url, {
    method: 'GET',
    cache: 'no-store',
    redirect: 'error',
  });
  assert.notEqual(legacy.url, url);
  assert.match(legacy.url, /[?&]_=/);
  assert.equal(legacy.redirect, undefined);
  const f = expoFixture();
  const signal = new AbortController();
  await f.fetch(url, {
    method: 'GET',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    credentials: 'include',
    redirect: 'follow',
    signal: signal.signal,
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.url, url);
  assert.equal(f.calls[0]!.init.credentials, 'omit');
  assert.equal(f.calls[0]!.init.redirect, 'error');
  assert.equal(
    f.calls[0]!.init.headers.find(
      ([key]: string[]) => key === 'cache-control'
    )[1],
    'no-store, no-cache'
  );
  assert.equal(
    f.calls[0]!.init.headers.find(([key]: string[]) => key === 'pragma')[1],
    'no-cache'
  );
  assert.equal(
    f.calls[0]!.init.headers.find(([key]: string[]) => key === 'user-agent')[1],
    'PaliWallet'
  );
  assert.equal(Object.hasOwn(f.calls[0]!.init, 'cache'), false);
  assert.equal(Object.hasOwn(f.calls[0]!.init, 'referrerPolicy'), false);
  signal.abort();
  assert.equal(f.cancelled(), 1);
});

test('native wrapper preserves POST bytes, snapshots headers and rejects Request/URL objects before dispatch', async () => {
  const f = expoFixture(),
    headers = new Headers({
      Accept: 'application/json',
      'Cache-Control': 'public',
    });
  const body = '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":3}';
  await f.fetch('http://127.0.0.1:1234/rpc?fixed=1', {
    method: 'POST',
    body,
    headers,
  });
  assert.equal(new TextDecoder().decode(f.calls[0]!.body!), body);
  assert.equal(headers.get('Cache-Control'), 'public');
  assert.equal(f.calls[0]!.url, 'http://127.0.0.1:1234/rpc?fixed=1');
  for (const input of [
    new URL('https://public.example/'),
    new Request('https://public.example/'),
    '',
  ])
    await assert.rejects(
      f.fetch(input as string, {}),
      /Invalid wallet request URL/
    );
  assert.equal(f.calls.length, 1);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    f.fetch('https://public.example/', { signal: abort.signal })
  );
  assert.equal(f.calls.length, 1);
});

test('native policy strips explicit cookies/referrer, preserves caller headers and rejects invalid options asynchronously', async () => {
  const f = expoFixture();
  const headers = {
    Cookie: 'fixture-cookie',
    cookie2: 'fixture-cookie2',
    Referer: 'https://fixture.invalid/private',
    Authorization: 'fixture-api-key',
  };
  await f.fetch('https://public.example/', { headers });
  const sent = new Headers(f.calls[0]!.init.headers);
  for (const key of ['Cookie', 'Cookie2', 'Referer'])
    assert.equal(sent.has(key), false);
  assert.equal(sent.get('Authorization'), 'fixture-api-key');
  assert.equal(sent.get('User-Agent'), 'PaliWallet');
  assert.equal(headers.Cookie, 'fixture-cookie');
  await assert.rejects(
    f.fetch('https://public.example/', null as unknown as RequestInit),
    /Invalid wallet request options/
  );
  await assert.rejects(
    f.fetch('https://public.example/', { headers: { 'bad\nname': 'fixture' } }),
    /Invalid wallet request headers/
  );
  assert.equal(f.calls.length, 1);
});

for (const mode of [
  'success',
  'status',
  'oversized',
  'invalid',
  'read-failure',
] as const) {
  test(`balance and Activity terminate owned native signals on ${mode}, keeping caller live`, async () => {
    for (const kind of ['balance', 'activity']) {
      const signals: AbortSignal[] = [];
      const transport: WalletHttpFetch = async (_url, init) => {
        signals.push(init.signal!);
        const request = init.body ? JSON.parse(String(init.body)) : null;
        if (mode === 'status') return new Response('', { status: 503 });
        if (mode === 'oversized')
          return new Response('x', {
            headers: { 'content-length': '9999999' },
          });
        if (mode === 'invalid') return new Response('{');
        if (mode === 'read-failure')
          return new Response(
            new ReadableStream({
              start(c) {
                c.error(Error('body failed'));
              },
            })
          );
        return new Response(
          JSON.stringify(
            request
              ? {
                  jsonrpc: '2.0',
                  id: request.id,
                  result: request.method === 'eth_chainId' ? '0x1' : '0x0',
                }
              : { status: '1', message: 'OK', result: [] }
          ),
          { headers: { 'content-type': 'application/json' } }
        );
      };
      const caller = new AbortController();
      const promise =
        kind === 'balance'
          ? createBalanceReader({
              fetch: createNativeHttpFetch(transport),
            }).readBalance(
              'ethereum',
              '0x1111111111111111111111111111111111111111',
              caller.signal
            )
          : new ActivityExplorerReader(createNativeHttpFetch(transport)).page(
              createActivityScope(
                'a'.repeat(64),
                'hd:60:0',
                '0x1111111111111111111111111111111111111111',
                'ethereum'
              ),
              'txlist',
              1,
              caller.signal,
              () => undefined
            );
      if (mode === 'success') await promise;
      else await assert.rejects(promise);
      assert(signals.length > 0 && signals.every((signal) => signal.aborted));
      assert.equal(caller.signal.aborted, false);
    }
  });
}

test('owned native transport propagates fetch rejection without retry or fallback', async () => {
  const error = Error('redirect refused');
  let calls = 0;
  const fetcher = createNativeHttpFetch(async () => {
    calls++;
    throw error;
  });
  await assert.rejects(
    fetcher('https://public.example/rpc', {}),
    (caught) => caught === error
  );
  assert.equal(calls, 1);
});

test('native factory explicitly wires one owned transport to all network consumers', async () => {
  const security = createSecurityTestFixture();
  await security.securityPreferences.load();
  security.custodyIdle.begin({}, () => undefined);
  const captures: Record<string, any[]> = {};
  let fillSlhRandom: ((bytes: Uint8Array) => void) | undefined;
  const qualifiedCrypto = { getRandomValues(bytes: Uint8Array) { bytes.fill(0x47); return bytes; } };
  const retired: string[] = [];
  const capture = (name: string) =>
    class {
      view = {};
      constructor(...args: any[]) {
        (captures[name] ??= []).push(args);
      }
      dispose() {
        retired.push(name);
      }
    };
  const routes: string[] = [];
  const target = NATIVE_NETWORKS.find(network => network.id === 'syscoin-nevm')!;
  const targetId = '0x' + BigInt(target.chainId).toString(16);
  const fetcher: WalletHttpFetch = async (url, init) => {
    routes.push('configured');
    assert.equal(url, target.rpcUrl);
    const request = JSON.parse(String(init.body));
    assert.equal(request.method, 'eth_chainId');
    return Response.json({ jsonrpc: '2.0', id: request.id, result: targetId });
  };
  const balance = { readBalance() {} };
  const prepareWalletConnectRuntime = () => {
    assert.fail('unexpected WalletConnect runtime preparation');
  };
  const unexpectedFeature = () => assert.fail('unexpected feature operation in HTTP factory fixture');
  const factory = evaluate('../src/platform/nativeFactory.native.ts', {
    '../notifications/service': { nativeActivityNotifications: { replaceAccountTypes: unexpectedFeature, disableOwner: unexpectedFeature } },
    '../notifications/choices': { nativeNotificationChoices: unexpectedFeature },
    '../custody/accountIdentity': { parseNativeAccountId: unexpectedFeature },
    '../custody/privateAuthentication.ts': privateAuthentication,
    '../portfolio/scopedPortfolioAssets.ts': { createScopedPortfolioAssetReader: unexpectedFeature },
    '../../../../source/shared/evmFeeGuard': { assertSynchronousEvmFeeGuard },
    'react-native': { Platform: { OS: 'android' }, AppState: { currentState: 'active' }, Linking: { openURL: unexpectedFeature } },
    '../crypto/sentryCrypto.native': {
      createNativeSentryCryptoExecutor: (...options: unknown[]) => {
        assert.equal(options.length, 0, 'production chooses its fixed isolated host');
        return unexpectedFeature;
      },
    },
    '../crypto/native': { createNativeSlhCapability: (fill: (bytes: Uint8Array) => void) => {
      fillSlhRandom = fill;
      return { open: unexpectedFeature, purgePublicCache: unexpectedFeature };
    } },
    '../custody/networkView': { createNativeNetworkView: (...args: unknown[]) => { captures.networks = args; return ({
      getSnapshot: () => null, getContextRevision: unexpectedFeature,
      subscribe: () => () => undefined, select: unexpectedFeature, cancel() {},
    }); } },
    '../custody/dappControl': { createNativeDappControlHost: (ports: unknown) => { captures.controls = [ports]; return { context: () => null, prepare: unexpectedFeature }; } },
    '../custody/dappRpcReads': { createNativeDappRpcReadHost: () => ({ read: unexpectedFeature }) },
    '../custody/dappWalletReads': nativeWalletReads,
    '../../../../source/shared/dappWalletReads': dappWalletReads,
    '../../../../source/shared/erc20': erc20,
    '../../../../source/shared/sptInventory': sptInventory,
    '../custody/dappSentry': { createNativeDappSentryHost: () => ({ prepare: unexpectedFeature }) },
    '../custody/dappSyscoin': { createNativeDappSyscoinHost: () => ({ registration: unexpectedFeature, anchor: unexpectedFeature, read: unexpectedFeature }) },
    '../portfolio/nativeWatchAsset': {
      createNativeWatchAssetObserver: () => unexpectedFeature,
      prepareNativeWatchAsset: unexpectedFeature,
    },
    '../portfolio/nativeRecipientResolver': { createNativeRecipientResolver: () => ({ resolve: unexpectedFeature }) },
    './security': security,
    './walletConnectRuntime': { prepareWalletConnectRuntime },
    './credentialPort.ts': credentialPlatform,
    './credential.native': {
      createNativeCredentialPort: createTestCredentialPort,
      isNativeCredentialPromptActive: () => false,
      nativeCredentialAuthentication: { cancel() { retired.push('authentication'); }, run: unexpectedFeature },
    },
    '../hardware/trezorTransport.native': {
      createNativeTrezorSessions: (options: { randomBytes(length: number): Uint8Array }) => createTrezorSessions({
        ...options,
        loadClient: async () => assert.fail('unexpected Trezor SDK load in native factory fixture'),
        openURL: async () => assert.fail('unexpected Trezor handoff in native factory fixture'),
      }),
    },
    '../crypto/sentryPublicKey.native': {
      createNativeSentryPublicKeyDeriver: () => () => assert.fail('unexpected Sentry derivation in native factory fixture'),
    },
    '../custody/ledgerAccounts.ts': { NativeLedgerAccounts: capture('ledger') },
    '../../../../source/utils/security/blacklistService': {
      blacklistService: {
        checkUrl() { assert.fail('unexpected site check in factory wiring test'); },
        checkAddress() { assert.fail('unexpected address check in factory wiring test'); },
      },
    },
    '../connections/controller.ts': { NativeConnectionsController: capture('connections') },
    '../custody/authority.ts': { NativeCustodyAuthority: capture('authority'), CustodyOperationError },
    '../custody/utxoActivity.ts': {
      createNativeUtxoActivity: (...args: unknown[]) => {
        captures.utxoActivity = args;
        return 'utxo-activity-owner';
      },
    },
    '../core/utxoActivity.ts': {
      createUtxoActivityReader: (options: unknown) => {
        captures.utxoActivityReader = [options];
        return 'utxo-activity-reader';
      },
    },
    '../custody/keyringRuntime.ts': {
      createKeyringRuntimeFactory: (options: unknown) => {
        captures.factory = [options];
        return { open() {} };
      },
    },
    '../custody/evmTransferReadRpc.ts': {
      EvmTransferReadRpc: capture('observation'),
    },
    '../custody/recovery.ts': {
      NativeRecoveryCoordinator: capture('recovery'),
    },
    '../custody/walletRemoval.ts': { NativeWalletRemoval: capture('removal') },
    '../custody/recoveryInventory.ts': {
      readRecoveryInventory() {
        assert.fail('unexpected inventory read');
      },
    },
    '../custody/seedBackup.ts': { SeedBackupFlow: capture('backup') },
    '../custody/hdKeyExport.ts': { HdKeyExportFlow: capture('key') },
    '../custody/transfers.ts': { NativeTransfers: capture('transfers') },
    '../portfolio/nativeTokens.ts': { NativeTokens: class extends capture('tokens') {
      view = { subscribe: () => () => { retired.push('token-observer'); } };
    } },
    '../activity/nativeActivity.ts': { NativeActivity: capture('activity') },
    '../activity/explorerReader.ts': {
      ActivityExplorerReader: capture('explorer'),
    },
    '../activity/receiptReader.ts': {
      ActivityReceiptReader: capture('receipt'),
    },
    '../portfolio/erc20ReadRpc.ts': {
      createErc20Reader: (options: unknown) => {
        captures.erc20 = [options];
        return 'token-reader';
      },
    },
    '../portfolio/ownedTokenReader.ts': {
      createOwnedTokenReader: (fetch: unknown) => {
        captures.holdings = [fetch];
        return 'holdings-reader';
      },
    },
    '../portfolio/nftOwnershipReadRpc.ts': {
      createNftOwnershipReader: (options: unknown) => {
        captures.nft = [options];
        return 'nft-reader';
      },
      createNftEnumerationReader: (options: unknown) => {
        captures.nftEnumeration = [options];
        return 'nft-enumeration-reader';
      },
    },
    '../core/utxoBalanceReader.ts': {
      createUtxoBalanceReader({ fetch }: { fetch: WalletHttpFetch }) {
        assert.equal(fetch, fetcher);
        return { readAccount: async (...args: unknown[]) => args };
      },
    },
    '../core/utxoNetworks.ts': { hasUtxoEndpointOverride },
    '../../../../source/wallet/p2mrPaymentSigner.ts': { bindRegtestShrincsPublicKey },
    '../../../../source/wallet/utxoBlockbookReads.ts': { createOwnedUtxoBlockbookRead },
    '../../../../source/utils/syscoinPsbtReview.ts': { p2mrPaymentNetwork },
    '../core/utxoReadSession.ts': { exactUtxoResponseFetch },
    '../platformRpc.ts': {
      createBalanceReader: (options: unknown) => {
        captures.balance = [options];
        return balance;
      },
    },
    '../storage/native': {
      openNativeWalletStorage() {
        assert.fail('unexpected open');
      },
    },
    './cryptoBootstrap': {
      ensureNativeCryptoReady() {
        return Promise.resolve(qualifiedCrypto);
      },
    },
    './http': { walletFetch: fetcher },
  }, { process: { env: {} } });
  const bundle = factory.createNativeWalletControllers();
  const ledgerCount = bundle.ledgerConnection ? 2 : 1;
  assert.equal(captures.ledger!.length, ledgerCount);
  for (const args of captures.ledger!) assert.equal(args[0], bundle.authority);
  assert.equal(captures.connections![0][0].source, bundle.authority);
  assert.equal(captures.connections![0][0].preparePlatform, prepareWalletConnectRuntime);
  assert.equal(bundle.balanceReader.readBalance, balance.readBalance);
  assert.equal(typeof bundle.balanceReader.readUtxoBalance, 'function');
  const accountRead = [getUtxoNetwork('syscoin'), 'fixture-xpub', new AbortController().signal, () => {}] as const;
  assert.deepEqual(await captures.factory![0].readUtxoAccount(...accountRead), accountRead);
  assert.equal(typeof captures.factory![0].compactPaymentStore?.update, 'function');
  assert.equal(captures.factory![0].guardianSlotStore, undefined);
  assert(fillSlhRandom);
  assert.throws(() => fillSlhRandom!(new Uint8Array(16)), /NOT_READY/);
  await captures.factory![0].ensureCryptoReady();
  const random = new Uint8Array(16);
  fillSlhRandom(random);
  assert.deepEqual([...random], Array(16).fill(0x47), 'SLH randomness uses only the qualified native provider');
  for (const options of [
    captures.balance![0],
    captures.erc20![0],
    captures.transfers![0][2],
    ...captures.receipt!.map(args => args[0]),
  ])
    assert.equal(options.fetch, fetcher);
  for (const args of captures.explorer!) assert.equal(args[0], fetcher);
  assert.equal(captures.holdings![0], fetcher);
  assert.equal(captures.tokens![0][2], 'token-reader');
  assert.equal(captures.tokens![0][5], 'holdings-reader');
  assert.equal(captures.tokens![0][6], 'nft-reader');
  assert.equal(captures.tokens![0][7], 'nft-enumeration-reader');
  assert.equal(captures.nft![0], captures.erc20![0]);
  assert.equal(captures.nftEnumeration![0], captures.erc20![0]);
  assert.equal(captures.activity![0].length, 4);
  assert.equal(captures.utxoActivity![0], bundle.authority);
  assert.equal(captures.utxoActivity![2], 'utxo-activity-reader');
  assert.equal(bundle.utxoActivity, 'utxo-activity-owner');
  assert.equal(typeof captures.utxoActivityReader![0].fetch, 'function');
  // Execute both real approval stages using the exact transport ports composed
  // by the native factory, with only public authority persistence substituted.
  const address = '0x1111111111111111111111111111111111111111';
  const account = { id: 'hd:60:0', type: 'HDAccount' as const, index: 0, slip44: 60, address, label: 'Account' };
  let revision = 1;
  let catalogue: NativeWalletCatalogueSnapshot = { revision: 1, networks: NATIVE_NETWORKS.filter(network => network.id !== target.id), utxoNetworks: [],
    accounts: [account], active: { accountId: account.id, networkId: 'ethereum' } };
  const authority = {
    getSnapshot: (): CustodySnapshot => ({ phase: 'ready', revision, presence: 'existing', backup: 'confirmed', account: { network: 'ethereum', address }, error: null }),
    getCatalogue: () => catalogue, subscribe: () => () => undefined,
    selectNetwork: async () => { throw Error('Unexpected selection'); }, cancelAccountOperation() {},
    async manageNetwork(request: Parameters<import('../src/custody/authority.ts').NativeCustodyAuthority['manageNetwork']>[0]) {
      assert.equal(request.kind, 'save-network');
      if (request.kind !== 'save-network') throw Error('Unexpected mutation');
      revision++;
      catalogue = { ...catalogue, revision: catalogue.revision + 1, networks: [...catalogue.networks, request.registration] };
    },
  };
  const networks = createNativeNetworkView(authority, captures.networks![1]);
  const controls = createNativeDappControlHost({ ...captures.controls![0], networks,
    context: () => ({ revision, catalogueRevision: catalogue.revision, activeAccountId: account.id,
      networkId: 'ethereum', networkLabel: 'Ethereum', accounts: catalogue.accounts }),
  });
  const ambient = globalThis.fetch;
  globalThis.fetch = async () => { routes.push('ambient'); throw Error('Ambient HTTP is forbidden'); };
  try {
    const prepared = await controls.prepare(normalizeDappWalletControl('wallet_addEthereumChain', [{
      chainId: targetId, chainName: target.name, rpcUrls: [target.rpcUrl],
      nativeCurrency: { name: target.symbol, symbol: target.symbol, decimals: 18 },
    }]), { accountId: account.id, networkId: 'ethereum', address }, new AbortController().signal, () => {});
    try {
      assert.deepEqual(routes, ['configured']);
      let committed = 0;
      const result = await prepared.commit(() => {}, () => { committed++; });
      assert.deepEqual(routes, ['configured', 'configured']);
      assert.equal(result.result, null);
      result.assertCurrent();
      assert.equal(catalogue.networks.at(-1)!.chainId, target.chainId);
      assert.equal(committed, 1);
    } finally { prepared.dispose(); }
  } finally { globalThis.fetch = ambient; }
  factory.createNativeRecoveryCoordinator(bundle);
  const recovery = captures.recovery![0][0];
  assert.equal(recovery.owner, bundle.authority);
  assert.equal(typeof recovery.openStorage, 'function');
  await recovery.retireControllers();
  assert.deepEqual(retired, [
    ...(bundle.authentication ? ['authentication'] : []),
    'token-observer', 'tokens', 'transfers', 'key', 'backup', 'connections',
    ...Array.from({ length: ledgerCount }, () => 'ledger'),
  ]);
});

test('public platform and native Portfolio fallback bind platform-owned fetch; NativeWallet passes the explicit reader', () => {
  const fetcher = async () => {
    throw Error('no HTTP in wiring test');
  };
  const seen: unknown[] = [];
  evaluate('../src/platform.ts', {
    'react-native': { Platform: { OS: 'ios' } },
    'expo-secure-store': {},
    './core/publicAccountStorage.ts': {
      createPublicAccountStorage: () => ({}),
    },
    './activity/explorerReader.ts': {
      ActivityExplorerReader: class {
        constructor(fetch: unknown) {
          seen.push({ fetch });
        }
      },
    },
    './activity/receiptReader.ts': {
      ActivityReceiptReader: class {
        constructor(options: unknown) {
          seen.push(options);
        }
      },
    },
    './platformRpc.ts': {
      createBalanceReader: (options: unknown) => {
        seen.push(options);
        return {};
      },
    },
    './core/utxoBalanceReader.ts': {
      createUtxoBalanceReader: (options: unknown) => {
        seen.push(options);
        return {};
      },
    },
    './core/utxoActivity.ts': {
      createUtxoActivityReader: (options: unknown) => {
        seen.push(options);
        return {};
      },
    },
    './platform/http': { walletFetch: fetcher },
  });
  assert.equal(seen.length, 5);
  for (const options of seen) assert.equal((options as any).fetch, fetcher);
  const source = read('../src/screens/NativePortfolio.tsx');
  const dependencies: Record<string, unknown> = Object.fromEntries(
    [...source.matchAll(/from '([^']+)'/g)].map((match) => [match[1]!, {}])
  );
  const fallback = { readBalance() {} },
    explicit = { readBalance() {} },
    readers: unknown[] = [];
  const react = {
    createElement: (...args: unknown[]) => args,
    useMemo: (work: () => unknown) => work(),
    useState: (initial: unknown) => [initial, () => { throw Error('Unexpected state update in fetch wiring test'); }],
    useCallback: (callback: unknown) => callback,
    useLayoutEffect() {},
    useSyncExternalStore: () => ({ account: null }),
  };
  dependencies.react = { ...react, default: react };
  dependencies['react-native'] = {
    StyleSheet: { create: (value: unknown) => value },
  };
  dependencies['../ui'] = { colors: {} };
  dependencies['../platform/http'] = { walletFetch: fetcher };
  dependencies['../platformRpc'] = {
    createBalanceReader: (options: any) => {
      assert.equal(options.fetch, fetcher);
      return fallback;
    },
  };
  dependencies['../portfolio/nativePortfolio'] = {
    NativePortfolioController: class {
      constructor(_source: unknown, reader: unknown) {
        readers.push(reader);
      }
    },
  };
  const { NativePortfolio } = evaluate(
    '../src/screens/NativePortfolio.tsx',
    dependencies
  );
  NativePortfolio({ source: {} });
  NativePortfolio({ source: {}, reader: explicit });
  assert.deepEqual(readers, [fallback, explicit]);
  assert.match(
    read('../src/screens/NativeWallet.native.tsx'),
    /reader=\{balanceReader \?\? undefined\}/
  );
  assert.match(
    read('../src/screens/NativeWallet.native.tsx'),
    /setBalanceReader\(local\.balanceReader\)/
  );
});

test('NativeTransfers creates per-network RPCs with the injected native transport and preserves fixed context', async () => {
  let state: CustodySnapshot = {
    phase: 'ready',
    revision: 1,
    presence: 'existing',
    backup: 'confirmed',
    account: {
      address: '0x1111111111111111111111111111111111111111',
      network: 'ethereum',
    },
    error: null,
  };
  const listeners = new Set<(state: CustodySnapshot) => void>();
  const calls: string[] = [];
  const runtime = {
    releaseReplacement() {},
    async journal() {
      return {
        async load() {
          return null;
        },
      };
    },
  };
  const transfers = new NativeTransfers(
    {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      lock() {},
    },
    () => runtime as any,
    {
      fetch: async (url, init) => {
        calls.push(url);
        assert.equal(init.redirect, 'error');
        throw Error('stop before signing');
      },
    }
  );
  try {
    for (const network of [
      'ethereum',
      'syscoin-nevm-testnet',
      'ethereum',
    ] as const) {
      state = {
        ...state,
        revision: state.revision + 1,
        account: { ...state.account!, network },
      };
      for (const listener of listeners) listener(state);
      await assert.rejects(
        transfers.prepare('0x2222222222222222222222222222222222222222', '0.01')
      );
    }
    assert.equal(calls.length, 3);
    assert.equal(calls[0], calls[2]);
    assert.notEqual(calls[0], calls[1]);
  } finally {
    transfers.dispose();
  }
});
