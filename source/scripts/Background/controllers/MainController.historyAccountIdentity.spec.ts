jest.unmock('syscoinjs-lib');
jest.mock('@trezor/connect-webextension', () => ({
  __esModule: true,
  default: { on: jest.fn(), dispose: jest.fn().mockResolvedValue(undefined) },
  DEVICE_EVENT: 'device-event',
}));
jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: {
    cleanup: jest.fn(),
    notifyTransaction: jest.fn(),
    updatePendingTransactionBadge: jest.fn(),
  },
}));
jest.mock(
  'scripts/Background/controllers/providers/patchFetchWithPaliHeaders',
  () => ({
    patchFetchWithPaliHeaders: jest.fn(),
  })
);
jest.mock(
  'scripts/Background/controllers/providers/walletHttpIdentity',
  () => ({
    ...jest.requireActual(
      'scripts/Background/controllers/providers/walletHttpIdentity'
    ),
    withWalletBackend: async (
      _endpoint: string,
      work: () => Promise<unknown>
    ) => work(),
  })
);

import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import http from 'http';
import https from 'https';
import { utils as sys } from 'syscoinjs-lib';

import { createTestKeyringManager } from '../../../../tests/fixtures/extensionKeyring';
import { attachImportedRecoveryCryptoFixture } from '../../../../tests/fixtures/importedRecoveryCrypto';
import { REGTEST_SHRINCS_GENESIS } from '../../../shared/p2mrPaymentAddress';
import { getController, notificationManager } from 'scripts/Background';
import DAppController from 'scripts/Background/controllers/DAppController';
import MainController from 'scripts/Background/controllers/MainController';
import { CancellablePromises } from 'scripts/Background/controllers/promises/cancellablesPromises';
import TransactionsManager from 'scripts/Background/controllers/transactions';
import { clearFetchBackendAccountCache } from 'scripts/Background/controllers/utils/fetchBackendAccountWrapper';
import { loadSlip44State, walletPersistenceGate } from 'state/paliStorage';
import store from 'state/store';
import {
  restoreVaultSnapshot,
  setAccountPropertyByIdAndType,
} from 'state/vault';
import vaultCache from 'state/vaultCache';
import { setActiveSlip44 } from 'state/vaultGlobal';
import { INetworkType, KeyringAccountType } from 'types/network';
import { chromeStorage } from 'utils/storageAPI';

// Public, disposable test fixtures. No seed/key is taken from a user or exported.
const PHRASE = 'test test test test test test test test test test test junk';
const TYPE = KeyringAccountType.Imported;
const network = {
  kind: INetworkType.Syscoin,
  slip44: 1,
  chainId: 5700,
  url: 'https://utxo-incarnation.synthetic.invalid',
  currency: 'tsys',
  utxoBackendChain: 'test' as const,
  label: 'Synthetic UTXO history',
};
const row = (digit: string) => ({
  txid: digit.repeat(64),
  confirmations: 1,
  blockHeight: 100,
  blockTime: 1700000000,
  fees: '1000',
  value: '100000',
  vin: [{ value: '101000', isOwn: true }],
  vout: [{ value: '100000', isOwn: false }],
});
const oldRow = row('a');
const currentRow = row('c');
const body = (transactions: any[]) => ({
  balance: '0',
  unconfirmedBalance: '0',
  txs: transactions.length,
  unconfirmedTxs: 0,
  transactions,
});
const deferred = () => {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let wallet: any;
let manager: any;
let wifs: string[];
let disk: Record<string, any>;
let transport: jest.SpyInstance;
let oldRead: ReturnType<typeof deferred>;
let original: any;
let policy: 'initial' | 'pending-old' | 'fail-new' | 'healthy-new';
const rows = () =>
  store.getState().vault.accountTransactions[TYPE]?.[0]?.syscoin?.[5700] || [];
const refresh = () =>
  wallet.updateUserTransactionsState({
    activeNetwork: network,
    isBitcoinBased: true,
    isPolling: true,
    forceRefresh: true,
  });
const advanceImportRefresh = async () => {
  await jest.advanceTimersByTimeAsync(10);
  // Let real getLatestUpdateForCurrentAccount and its fire-and-forget history settle.
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  const deny = () => {
    throw new Error(
      'External I/O is forbidden in this synthetic read-ownership probe'
    );
  };
  jest.spyOn(http, 'request').mockImplementation(deny);
  jest.spyOn(http, 'get').mockImplementation(deny);
  jest.spyOn(https, 'request').mockImplementation(deny);
  jest.spyOn(https, 'get').mockImplementation(deny);
  jest.spyOn(globalThis, 'fetch').mockImplementation(deny);
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  walletPersistenceGate.blocked = false;
  vaultCache.clearCache();
  clearFetchBackendAccountCache();
  const hd = new sys.HDSigner(PHRASE, '', true);
  wifs = [1, 2, 3].map((index) =>
    hd.deriveKeypair(`m/84'/1'/7'/0/${index}`).toWIF()
  );
  const anchor = sys.bitcoinjs.payments.p2wpkh({
    pubkey: hd.deriveKeypair("m/84'/1'/0'/0/0").publicKey,
    network: sys.syscoinNetworks.testnet,
  }).address;
  const groups = () =>
    Object.fromEntries(
      Object.values(KeyringAccountType).map((type) => [type, {}])
    );
  const accounts: any = groups();
  accounts.HDAccount[0] = {
    id: 0,
    address: anchor,
    xpub: 'synthetic-public-anchor',
    label: 'Anchor',
  };
  store.dispatch(
    restoreVaultSnapshot({
      ...store.getState().vault,
      activeNetwork: network,
      activeAccount: { id: 0, type: KeyringAccountType.HDAccount },
      isBitcoinBased: true,
      accounts,
      accountAssets: groups(),
      accountTransactions: groups(),
    } as any)
  );
  store.dispatch(setActiveSlip44(1));
  disk = {};
  jest.spyOn(chromeStorage, 'setItems').mockImplementation(async (items) => {
    Object.assign(disk, structuredClone(items));
  });
  jest
    .spyOn(chromeStorage, 'setItem')
    .mockImplementation(async (key, value) => {
      disk[key] = structuredClone(value);
    });
  jest
    .spyOn(chromeStorage, 'getItem')
    .mockImplementation(async (key) => structuredClone(disk[key] ?? null));
  jest
    .spyOn(chromeStorage, 'getItems')
    .mockImplementation(async (keys) =>
      Object.fromEntries(
        keys
          .filter((key) => Object.prototype.hasOwnProperty.call(disk, key))
          .map((key) => [key, structuredClone(disk[key])])
      )
    );
  manager = createTestKeyringManager();
  manager.setVaultStateGetter(() => store.getState().vault);
  manager.isUnlocked = () => true;
  attachImportedRecoveryCryptoFixture(manager);
  manager.withSecureData = (operation: (password: string) => unknown) =>
    operation('public disposable fixture password');
  wallet = Object.create(MainController.prototype);
  Object.assign(wallet, {
    walletSessionGeneration: 0,
    walletStateGeneration: 0,
    networkRequestGeneration: 0,
    transactionUpdateRequestId: 0,
    transactionUpdateCommitId: 0,
    getActiveKeyring: () => manager,
    resetAutoLockTimer: jest.fn(),
    cancellablePromises: new CancellablePromises(),
    transactionsManager: TransactionsManager(),
    updateAssetsFromCurrentAccount: jest.fn().mockResolvedValue(undefined),
    updateUserNativeBalance: jest.fn().mockResolvedValue(undefined),
  });
  wallet.transactionsManager.utils.clearCache();
  const dapp = DAppController(
    () => true,
    () => wallet.walletStateGeneration
  );
  jest.mocked(getController).mockReturnValue({ wallet, dapp } as any);
  oldRead = deferred();
  policy = 'initial';
  transport = jest
    .spyOn(sys, 'fetchBackendAccount')
    .mockImplementation(async (_url, account) => {
      if (policy === 'initial') return body([]);
      if (account === original.address) return oldRead.promise;
      if (policy === 'healthy-new') return body([currentRow]);
      throw new Error('Synthetic newer-account history failure');
    });
});

afterEach(() => {
  wallet.transactionsManager.utils.clearCache();
  clearFetchBackendAccountCache();
  vaultCache.clearCache();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const importOriginalAndStartRead = async () => {
  original = await wallet.importAccountFromPrivateKey(wifs[0], 'Original A');
  expect(original.id).toBe(0);
  expect(original.xpub).toBe(original.address);
  await advanceImportRefresh();
  expect(wallet.transactionUpdateCommitId).toBeGreaterThan(0);
  // The real transport retains completed requests for 100ms; let that expire
  // before admitting the intentionally delayed fresh A read.
  await jest.advanceTimersByTimeAsync(110);
  policy = 'pending-old';
  const pending = refresh();
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
  expect(transport).toHaveBeenLastCalledWith(
    network.url,
    original.address,
    expect.stringContaining('details=txsummary'),
    false,
    undefined,
    expect.objectContaining({
      signal: expect.any(AbortSignal),
      fetch: expect.any(Function),
    })
  );
  expect(transport).toHaveBeenCalledTimes(2);
  return { pending };
};

const replaceThroughNormalImports = async (newerSucceeds = false) => {
  policy = 'fail-new';
  const bridge = await wallet.importAccountFromPrivateKey(wifs[1], 'Bridge B');
  expect(bridge.id).toBe(1);
  await advanceImportRefresh();
  expect(store.getState().vault.activeAccount).toEqual({ id: 1, type: TYPE });
  await wallet.removeAccount(0, TYPE, {
    activeAccount: { id: bridge.id, type: TYPE, address: bridge.address },
    address: original.address,
    network: { kind: network.kind, chainId: network.chainId, url: network.url },
    slip44: network.slip44,
  });
  expect((await loadSlip44State(1)).accounts[TYPE]?.[0]).toBeUndefined();
  const replacement = await wallet.importAccountFromPrivateKey(
    wifs[2],
    'Replacement C'
  );
  expect(replacement.id).toBe(original.id);
  expect(replacement.address).not.toBe(original.address);
  expect(replacement.xpub).toBe(replacement.address);
  expect(store.getState().vault.activeAccount).toEqual({ id: 0, type: TYPE });
  expect((await loadSlip44State(1)).accounts[TYPE][0].address).toBe(
    replacement.address
  );
  if (newerSucceeds) policy = 'healthy-new';
  await advanceImportRefresh();
  expect(wallet.walletSessionGeneration).toBe(0);
  return replacement;
};

it('healthy unchanged WIF account accepts its completed UTXO history', async () => {
  const { pending } = await importOriginalAndStartRead();
  oldRead.resolve(body([oldRow]));
  await pending;
  expect(rows().map((tx: any) => tx.txid)).toEqual([oldRow.txid]);
});

it('healthy auto-selection to a different imported ID rejects the old UTXO completion', async () => {
  const { pending } = await importOriginalAndStartRead();
  policy = 'fail-new';
  await wallet.importAccountFromPrivateKey(wifs[1], 'Bridge B');
  await advanceImportRefresh();
  oldRead.resolve(body([oldRow]));
  await pending;
  expect(store.getState().vault.activeAccount).toEqual({ id: 1, type: TYPE });
  expect(rows()).toEqual([]);
});

it('a successful newer incarnation read retains C history against the older A completion', async () => {
  const { pending } = await importOriginalAndStartRead();
  await replaceThroughNormalImports(true);
  expect(rows().map((tx: any) => tx.txid)).toEqual([currentRow.txid]);
  oldRead.resolve(body([oldRow]));
  await pending;
  expect(rows().map((tx: any) => tx.txid)).toEqual([currentRow.txid]);
});

it('must not attach old A history to durably imported C at the reused ID after newer read failures', async () => {
  const { pending } = await importOriginalAndStartRead();
  const replacement = await replaceThroughNormalImports();
  expect(rows()).toEqual([]);
  oldRead.resolve(body([oldRow]));
  await pending;
  expect(store.getState().vault.accounts[TYPE][0].address).toBe(
    replacement.address
  );
  expect(rows().map((tx: any) => tx.txid)).toEqual([]);
  expect(
    notificationManager.updatePendingTransactionBadge
  ).not.toHaveBeenLastCalledWith([oldRow]);
});

it('joins an older pending read after five seconds for an unchanged account', async () => {
  const { pending } = await importOriginalAndStartRead();
  await jest.advanceTimersByTimeAsync(5100);
  const joined = refresh();
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
  expect(transport).toHaveBeenCalledTimes(2);
  oldRead.resolve(body([oldRow]));
  await Promise.all([pending, joined]);
  expect(rows().map((tx: any) => tx.txid)).toEqual([oldRow.txid]);
});

it('retains a current HD history read when receiving address rotates under the same xpub', async () => {
  manager.getDecryptedMnemonic = () => PHRASE;
  const account = await wallet.createAccount(
    'Rotating HD account',
    'HDAccount',
    true
  );
  await advanceImportRefresh();
  await jest.advanceTimersByTimeAsync(110);
  transport.mockImplementation(async () => oldRead.promise);
  const pending = refresh();
  const nextAddress = sys.bitcoinjs.payments.p2wpkh({
    pubkey: new sys.HDSigner(PHRASE, '', true).deriveKeypair("m/84'/1'/1'/0/1")
      .publicKey,
    network: sys.syscoinNetworks.testnet,
  }).address;
  jest.spyOn(manager, 'updateReceivingAddress').mockResolvedValue(nextAddress);
  await wallet.updateUtxoReceivingAddress();
  const latest = store.getState().vault.accounts.HDAccount[account.id];
  expect(latest.address).not.toBe(account.address);
  expect(latest.xpub).toBe(account.xpub);
  oldRead.resolve(body([oldRow]));
  await pending;
  expect(
    store
      .getState()
      .vault.accountTransactions.HDAccount[account.id].syscoin[5700].map(
        (tx: any) => tx.txid
      )
  ).toEqual([oldRow.txid]);
});

it('normalizes EVM address casing without invalidating the same account read', async () => {
  const initial = store.getState().vault;
  const evmNetwork = {
    ...network,
    kind: INetworkType.Ethereum,
    slip44: 60,
    chainId: 1,
    currency: 'eth',
  };
  store.dispatch(
    restoreVaultSnapshot({
      ...initial,
      activeNetwork: evmNetwork,
      isBitcoinBased: false,
    } as any)
  );
  store.dispatch(setActiveSlip44(60));
  const account = await wallet.importAccountFromPrivateKey(
    `0x${'01'.padStart(64, '0')}`,
    'EVM case control'
  );
  expect(account.address).not.toBe(account.address.toLowerCase());
  const completed = deferred();
  wallet.transactionsManager.utils.updateTransactionsFromCurrentAccount =
    jest.fn(() => completed.promise);
  const pending = wallet.updateUserTransactionsState({
    activeNetwork: evmNetwork,
    isBitcoinBased: false,
    isPolling: true,
  });
  store.dispatch(
    setAccountPropertyByIdAndType({
      id: account.id,
      type: TYPE,
      property: 'address',
      value: account.address.toLowerCase(),
    })
  );
  const tx = { hash: `0x${'d'.repeat(64)}`, blockNumber: 1, confirmations: 1 };
  wallet.reconcileLocalPendingEvmSmartAccountTransactions = jest
    .fn()
    .mockResolvedValue(undefined);
  completed.resolve([tx]);
  await pending;
  expect(
    store.getState().vault.accountTransactions[TYPE][account.id].ethereum[1]
  ).toEqual([tx]);
});

it('restores the original BIP84 account zero separately from the selected HD account', async () => {
  manager.getDecryptedMnemonic = () => PHRASE;
  const vault = store.getState().vault;
  const originalAddress = vault.accounts.HDAccount[0].address;
  const before = await manager.deriveSyscoinHDAccount(0, 'New HD account');
  expect(before.paymentProfile).toBe('shrincs-pending');
  store.dispatch(
    restoreVaultSnapshot({
      ...vault,
      accounts: { ...vault.accounts, HDAccount: { 0: before } },
    } as any)
  );
  const restored = await wallet.restoreLegacySyscoinAccount(
    'Original account zero',
    0
  );
  expect(restored.isImported).toBe(true);
  expect(restored.legacySyscoinDerivationIndex).toBe(0);
  expect(restored.address).toBe(originalAddress);
  expect(store.getState().vault.accounts.HDAccount[0]).toEqual(before);
  expect(store.getState().vault.accounts.Imported[restored.id].xpub).toEqual(
    restored.xpub
  );
  await expect(
    wallet.restoreLegacySyscoinAccount('Duplicate', 0)
  ).rejects.toThrow('already exists');
});

it('refreshes each P2MR window once and reuses discovered roots on the next balance refresh', async () => {
  const pageAt = (start: number) => {
    const roots = (offset: number) =>
      Array.from({ length: 20 }, (_, i) =>
        (offset + start + i + 1).toString(16).padStart(64, '0')
      ).join('');
    const descriptor = [
      'p2mrw1',
      REGTEST_SHRINCS_GENESIS,
      start,
      start,
      roots(0),
      roots(100),
    ].join(':');
    return parsePaymentWindow(descriptor, REGTEST_SHRINCS_GENESIS, 'bcrt');
  };
  const initial = pageAt(0);
  const next = pageAt(20);
  const regtest = {
    ...network,
    chainId: 31337,
    currency: 'rsys',
    utxoBackendChain: 'regtest',
  };
  const vault = store.getState().vault;
  const account = {
    ...vault.accounts.HDAccount[0],
    address: initial.receive[0].address,
    paymentProfile: 'p2mr-hd-v1',
    xpub: initial.descriptor,
  };
  store.dispatch(
    restoreVaultSnapshot({
      ...vault,
      activeNetwork: regtest,
      accounts: { ...vault.accounts, HDAccount: { 0: account } },
    } as any)
  );
  const derive = jest.fn(async () => next);
  let oldWindowBalance = '100';
  const readSummary = jest.fn(async (descriptor: string) => ({
    address: descriptor,
    balance: descriptor === initial.descriptor ? oldWindowBalance : '20',
    unconfirmedBalance: '0',
    unconfirmedTxs: 0,
  }));
  const read = {
    assertCurrent: jest.fn(),
    getP2MRIssuedState: async () => ({ receive: 20, change: 0 }),
    readPaymentWindowSummary: readSummary,
  };
  wallet.captureUtxoSigningContext = () => ({
    keyring: { deriveP2MRPaymentWindow: derive },
    withRead: (operation: (context: typeof read) => unknown) => operation(read),
  });
  wallet.targetedBalanceVersions = new Map();
  delete wallet.updateUserNativeBalance;
  const refreshBalance = () =>
    wallet.updateUserNativeBalance({
      activeAccount: vault.activeAccount,
      activeNetwork: regtest,
      isBitcoinBased: true,
      isPolling: true,
    });
  for (const expected of ['0.0000012', '0.0000022']) {
    readSummary.mockClear();
    await expect(refreshBalance()).resolves.toEqual({ status: 'updated' });
    expect(readSummary.mock.calls.map(([page]) => page)).toEqual([
      initial.descriptor,
      next.descriptor,
    ]);
    expect(store.getState().vault.accounts.HDAccount[0].balances.syscoin).toBe(
      expected
    );
    oldWindowBalance = '200';
  }
  expect(derive).toHaveBeenCalledTimes(1);
  expect(
    (await loadSlip44State(1)).accounts.HDAccount[0].paymentWatchPages
  ).toEqual([next.descriptor]);
  expect(transport).not.toHaveBeenCalled();
});

it('persists HD discovery pages before extension receive and change enter a new page', async () => {
  jest.useRealTimers();
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: jest.requireActual('crypto').webcrypto,
  });
  transport.mockRestore();
  const before = process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
  process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = '1';
  const { SoftwareKeyring, createKeyringHost } = jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/software.js'
  );
  const { regtestShrincsPaymentInWorker } = jest.requireActual(
    '../../../wallet/regtestShrincsPayment'
  );
  const rows = new Map();
  const ring = new SoftwareKeyring(
    createKeyringHost({
      get: async (k: string) => rows.get(k),
      set: async (k: string, v: unknown) => {
        rows.set(k, v);
      },
      deleteItem: async (k: string) => {
        rows.delete(k);
      },
      createManyIfAbsent: async (entries: Record<string, unknown>) => {
        Object.entries(entries).forEach(([k, v]) => rows.set(k, v));
        return true;
      },
    }),
    {
      captureEvmSubmission: null,
      requireRegtestShrincsPayment: async () => {},
      deriveRegtestShrincsPaymentPublicKey: async (secret: string) =>
        (await regtestShrincsPaymentInWorker(secret)).publicKey,
    }
  );
  try {
    const regtest = {
      ...network,
      chainId: 31337,
      utxoBackendChain: 'regtest',
      currency: 'rsys',
    };
    const getVault = () => store.getState().vault;
    store.dispatch(
      restoreVaultSnapshot({
        ...getVault(),
        activeNetwork: regtest,
        accounts: { ...getVault().accounts, HDAccount: {} },
      } as any)
    );
    ring.setVaultStateGetter(getVault);
    const root = await ring.initializeWalletSecurely(
      PHRASE,
      'Disposable public testing password 123!'
    );
    store.dispatch(
      restoreVaultSnapshot({
        ...getVault(),
        accounts: { ...getVault().accounts, HDAccount: { 0: root } },
      } as any)
    );
    let counters = { receivingIndex: 19, changeIndex: 19 };
    const check = () => {};
    const read = {
      assertCurrent: check,
      signal: new AbortController().signal,
      assertP2MRPaymentActive: async () => {},
      authorizeP2MRWatchPage: () => {},
      paymentWatchPages: () => [],
      getP2MRIssuedState: async () => ({
        receive: counters.receivingIndex,
        change: counters.changeIndex,
      }),
      allocateUtxoAddress: async (
        select: (current: typeof counters) => {
          issued: { index: number };
          state: typeof counters;
        }
      ) => {
        const next = select(counters);
        if (next.issued.index >= 20) {
          expect(
            getVault().accounts.HDAccount[0].paymentWatchPages?.length
          ).toBeGreaterThan(0);
          expect(
            (await loadSlip44State(1)).accounts.HDAccount[0].paymentWatchPages
              .length
          ).toBeGreaterThan(0);
        }
        counters = next.state;
        return next.issued;
      },
      fetch: async (url: string) => ({
        ok: true,
        json: async () => ({
          address: decodeURIComponent(new URL(url).pathname.split('/').at(-1)!),
          tokens: [],
        }),
      }),
    };
    wallet.captureUtxoSigningContext = () => ({
      keyring: ring,
      assertCurrent: check,
      assertWalletReviewCurrent: check,
      context: {
        account: { ...getVault().accounts.HDAccount[0], type: 'HDAccount' },
      },
      withRead: (op: (context: typeof read) => unknown) => op(read),
    });
    const first = await wallet.updateUtxoReceivingAddress(),
      change = await wallet.getChangeAddress(0);
    const second = await wallet.updateUtxoReceivingAddress(),
      nextChange = await wallet.getChangeAddress(0);
    expect(new Set([first, second, change, nextChange]).size).toBe(4);
    expect(counters).toEqual({ receivingIndex: 21, changeIndex: 21 });
  } finally {
    await ring.destroy();
    if (originalCrypto)
      Object.defineProperty(globalThis, 'crypto', originalCrypto);
    if (before === undefined)
      delete process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
    else process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = before;
  }
}, 120000);
