jest.unmock('syscoinjs-lib');
jest.mock('@trezor/connect-webextension', () => ({
  __esModule: true,
  default: { on: jest.fn(), dispose: jest.fn().mockResolvedValue(undefined) },
  DEVICE_EVENT: 'device-event',
}));
jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));

import http from 'http';
import https from 'https';

import { loadSlip44State, walletPersistenceGate } from 'state/paliStorage';
import store, { persistCommittedWalletState } from 'state/store';
import {
  createAccount,
  restoreVaultSnapshot,
  setActiveAccount,
} from 'state/vault';
import vaultCache from 'state/vaultCache';
import { setActiveSlip44 } from 'state/vaultGlobal';
import { INetworkType, KeyringAccountType } from 'types/network';

import MainController from './MainController';
import SmartAccountController from './smartAccount';

const originalChrome = global.chrome;
let wallet: any;
let records: Record<string, any>;
let commits: number;
const projection = (vault: any) => ({
  active: vault.activeAccount,
  accounts: Object.values(vault.accounts.SmartAccount).map((account: any) => ({
    id: account.id,
    address: account.address,
    label: account.label,
    accountIndex: account.smartAccount.descriptor.accountIndex,
  })),
});

beforeEach(async () => {
  jest.useFakeTimers();
  const deny = () => {
    throw new Error('Smart creation must remain offline');
  };
  jest.spyOn(http, 'request').mockImplementation(deny);
  jest.spyOn(http, 'get').mockImplementation(deny);
  jest.spyOn(https, 'request').mockImplementation(deny);
  jest.spyOn(https, 'get').mockImplementation(deny);
  jest.spyOn(globalThis, 'fetch').mockImplementation(deny);
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  walletPersistenceGate.blocked = false;
  vaultCache.clearCache();
  const groups = () =>
    Object.fromEntries(
      Object.values(KeyringAccountType).map((type) => [type, {}])
    );
  const accounts = groups();
  accounts.HDAccount[0] = {
    id: 0,
    address: '0x0000000000000000000000000000000000000001',
    xpub: 'public-anchor',
    label: 'Anchor',
  };
  store.dispatch(
    restoreVaultSnapshot({
      ...store.getState().vault,
      activeNetwork: {
        kind: INetworkType.Ethereum,
        slip44: 60,
        chainId: 1,
        url: 'https://ethereum-rpc.publicnode.com',
        currency: 'eth',
        label: 'Synthetic EVM',
      },
      activeAccount: { id: 0, type: KeyringAccountType.HDAccount },
      isBitcoinBased: false,
      accounts,
      accountAssets: groups(),
      accountTransactions: groups(),
    } as any)
  );
  store.dispatch(setActiveSlip44(60));
  records = {};
  commits = 0;
  global.chrome = {
    runtime: { id: 'synthetic-smart-create' },
    storage: {
      local: {
        get: (keys: string[], callback: (result: any) => void) => {
          callback(
            Object.fromEntries(
              keys
                .filter((key) => key in records)
                .map((key) => [key, structuredClone(records[key])])
            )
          );
        },
        set: (items: Record<string, any>, callback: () => void) => {
          if (items['state-vault-60']) commits += 1;
          Object.assign(records, structuredClone(items));
          callback();
        },
      },
    },
  } as any;
  await persistCommittedWalletState(true);
  commits = 0;
  wallet = Object.create(MainController.prototype);
  wallet.getActiveKeyring = jest.fn();
  wallet.smartAccount = new SmartAccountController({
    getEthereumTransaction: jest.fn(deny),
  } as any);
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  vaultCache.clearCache();
  jest.restoreAllMocks();
  global.chrome = originalChrome;
});

it('cannot create a legacy smart account or commit caller-supplied metadata', async () => {
  const before = projection(store.getState().vault);
  await expect(
    wallet.createSmartAccount({ label: 'Removed route' })
  ).rejects.toMatchObject({ transactionNotBroadcast: true });
  const caller = { label: 'Explicit record', address: '0x' + '1'.repeat(40) };
  await expect(wallet.createSmartAccount(caller)).rejects.toMatchObject({
    transactionNotBroadcast: true,
  });
  await expect(
    wallet.createAccount('Removed route', KeyringAccountType.SmartAccount)
  ).rejects.toMatchObject({
    transactionNotBroadcast: true,
  });
  expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
  expect(commits).toBe(0);
  expect(projection(store.getState().vault)).toEqual(before);
  expect(projection(await loadSlip44State(60))).toEqual(before);
});

it('keeps HD account zero as the default management owner when another account is selected', () => {
  store.dispatch(
    createAccount({
      account: {
        id: 3,
        address: '0x3333333333333333333333333333333333333333',
        xpub: 'another-owner',
        label: 'Another owner',
      } as any,
      accountType: KeyringAccountType.HDAccount,
    } as any)
  );
  store.dispatch(
    setActiveAccount({ id: 3, type: KeyringAccountType.HDAccount })
  );
  expect(wallet.smartAccount.getWalletManagementAddress()).toBe(
    '0x0000000000000000000000000000000000000001'
  );
});

it('preserves the active non-smart management-owner fallback when HD account zero is absent', () => {
  const vault = store.getState().vault;
  const imported = {
    id: 4,
    address: '0x4444444444444444444444444444444444444444',
    xpub: 'imported-owner',
    label: 'Imported owner',
  };
  store.dispatch(
    restoreVaultSnapshot({
      ...vault,
      accounts: { ...vault.accounts, HDAccount: {}, Imported: { 4: imported } },
      activeAccount: { id: 4, type: KeyringAccountType.Imported },
    } as any)
  );
  expect(wallet.smartAccount.getWalletManagementAddress()).toBe(
    imported.address
  );
});
