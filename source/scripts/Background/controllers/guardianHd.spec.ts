import { webcrypto } from 'crypto';

import { createExtensionEvmNetworks } from '../../../shared/evmNetworks';
import { canUseGuardianWallet } from '../../../shared/guardianPort';
import * as network from '../../../wallet/guardianNetwork';
import {
  rememberGuardianCreation,
  takeGuardianCreation,
} from '../../../wallet/guardianOrigin';
import * as compactDb from '../../../wallet/utxoCompactSuccessorDb';

import { openGuardianHd, openGuardianFlow } from './guardianHd';
import type { UtxoCompactStore } from '../../../wallet/utxoCompactSuccessor';

const mockCreateFlow = jest.fn();
jest.mock(
  '../../../wallet/guardianFlow.mjs',
  () => ({
    createGuardianFlow: (...args: unknown[]) => mockCreateFlow(...args),
  }),
  { virtual: true }
);

jest.mock('state/store', () => ({ getState: () => mockState }));
let mockState: any;
const phrase =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const current = () => undefined;
const hd = (id: number) => {
  const { getAddressDerivationPath } = jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/utils/derivation-paths'
  );
  const { deriveEvmAccountFromMnemonic } = jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer'
  );
  const { address, publicKey } = deriveEvmAccountFromMnemonic(
    phrase,
    getAddressDerivationPath('eth', 60, 0, false, id)
  );
  return {
    id,
    label: 'Account ' + id,
    address,
    xpub: publicKey,
    xprv: 'encrypted',
  };
};
const first = hd(0);
const fourth = hd(3);

function fixture() {
  const activeNetwork = { ...createExtensionEvmNetworks()[5757] };
  const accounts = { 0: { ...first }, 3: { ...fourth } };
  const vault = {
    isBitcoinBased: false,
    activeNetwork,
    activeAccount: { id: 3, type: 'HDAccount' },
    accounts: { HDAccount: accounts },
  };
  const vaultGlobal = { activeSlip44: 60 };
  mockState = { vault, vaultGlobal };
  const keyring = {
    isUnlocked: jest.fn(() => true),
    isSeedValid: (p: string) => p === phrase,
  };
  const assertCurrent = jest.fn(current);
  const getSeed = jest.fn(async () => phrase);
  const host = { capture: () => ({ keyring, assertCurrent }), getSeed };
  return {
    vault,
    vaultGlobal,
    accounts,
    keyring,
    assertCurrent,
    getSeed,
    host,
  };
}

it('authenticates one seed, binds sparse HD indices, and opens only stateless role keys', async () => {
  Object.assign(globalThis.crypto, { subtle: webcrypto.subtle });
  const f = fixture();
  const access = await openGuardianHd(f.host, 'synthetic', current);
  expect(f.getSeed).toHaveBeenCalledTimes(1);
  expect(f.getSeed).toHaveBeenCalledWith('synthetic');
  const entries = await access.accounts.list();
  expect(entries.map((a) => [a.id, a.label])).toEqual([
    ['primary', 'Account 3'],
    ['hd-0', 'Account 0'],
  ]);
  expect(entries[0].address).not.toBe(entries[1].address);
  expect(entries[0].address).not.toEqual(fourth.address);
  expect(
    (await access.accounts.get().guardianOpening('owner', BigInt(0), BigInt(0)))
      .nextSignatureBytes
  ).toBe(5777);
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(JSON.stringify(entries)).not.toContain(phrase);
  f.vault.activeAccount = { id: 0, type: 'HDAccount' };
  expect(() => access.check()).toThrow();
  f.vault.activeAccount = { id: 3, type: 'HDAccount' };
  expect(() => access.check()).toThrow();
  const restored = await openGuardianHd(f.host, 'synthetic', current);
  expect(restored.primary.address).toBe(entries[0].address);
  f.keyring.isUnlocked.mockReturnValue(false);
  expect(() => restored.check()).toThrow();
});

it('the UI selection uses public metadata while the background requires an authenticated record', async () => {
  const f = fixture();
  f.accounts[3].xprv = '';
  expect(canUseGuardianWallet(mockState)).toBe(true);
  await expect(openGuardianHd(f.host, 'test', current)).rejects.toThrow();
  expect(f.getSeed).not.toHaveBeenCalled();
});

it.each([
  'Imported',
  'Ledger',
  'Trezor',
  'SmartAccount',
  'eth',
  'testnet',
  'altered',
  'slip',
  'locked',
  'replaced',
])('rejects %s before reading a recovery phrase', async (reason) => {
  const f = fixture();
  const { activeNetwork, activeAccount } = f.vault;
  switch (reason) {
    case 'eth':
      activeNetwork.chainId = 1;
      break;
    case 'testnet':
      Object.assign(activeNetwork, createExtensionEvmNetworks()[57057]);
      break;
    case 'altered':
      activeNetwork.url += '?other';
      break;
    case 'slip':
      f.vaultGlobal.activeSlip44 = 57;
      break;
    case 'locked':
      f.keyring.isUnlocked.mockReturnValue(false);
      break;
    case 'replaced':
      f.accounts[3].xpub = first.xpub;
      break;
    default:
      activeAccount.type = reason;
  }
  await expect(openGuardianHd(f.host, 'test', current)).rejects.toThrow();
  expect(f.getSeed).not.toHaveBeenCalled();
});

it('does not offer a saved same-address record at the wrong HD index', async () => {
  const f = fixture();
  Object.assign(f.accounts[0], { address: fourth.address, xpub: fourth.xpub });
  await expect(openGuardianHd(f.host, 'test', current)).rejects.toThrow(
    /does not match/
  );
});

it.each(['session', 'document', 'network', 'companion', 'account', 'zprv'])(
  'checks %s again after authentication',
  async (change) => {
    const f = fixture();
    const documentCurrent = jest.fn(current);
    const stale = () => {
      throw Error('gone');
    };
    f.getSeed.mockImplementation(async () => {
      switch (change) {
        case 'session':
          f.assertCurrent.mockImplementation(stale);
          break;
        case 'document':
          documentCurrent.mockImplementation(stale);
          break;
        case 'network':
          f.vault.activeNetwork.url += '?other';
          break;
        case 'companion':
          f.accounts[0].xpub = fourth.xpub;
          break;
        case 'account':
          f.vault.activeAccount.id = 0;
          break;
        case 'zprv':
          return 'zprv-not-a-phrase';
      }
      return phrase;
    });
    await expect(
      openGuardianHd(f.host, 'test', documentCurrent)
    ).rejects.toThrow();
    expect(f.getSeed).toHaveBeenCalledTimes(1);
  }
);

it('a same-phrase restore in a new vault never inherits a local grant', async () => {
  Object.assign(globalThis.crypto, { subtle: webcrypto.subtle });
  const local = '12'.repeat(16);
  const restored = '34'.repeat(16);
  const records = new Map<string, string>();
  const db: UtxoCompactStore = {
    async update(key, decide) {
      const next = decide(records.get(key));
      if (next === undefined) return false;
      records.set(key, next);
      return true;
    },
  };
  const mock = jest
    .spyOn(compactDb, 'extensionUtxoCompactSuccessorStore')
    .mockReturnValue(db);
  const before = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {},
  });
  try {
    const { host } = fixture();
    rememberGuardianCreation(host, phrase);
    await takeGuardianCreation(host, phrase, true)!(db, local, current);
    async function open(id: string) {
      const access = await openGuardianHd(
        { ...host, localVaultId: async () => id },
        'test',
        current
      );
      try {
        return await access.accounts
          .get()
          .guardianOpening('owner', BigInt(0), BigInt(0));
      } finally {
        access.close();
      }
    }
    const fresh = await open(local);
    expect(fresh.nextSignatureBytes).toBe(548);
    expect(await open(restored)).toEqual({
      ...fresh,
      nextSignatureBytes: 5777,
    });
    expect(records.size).toBe(1);
  } finally {
    mock.mockRestore();
    if (before) Object.defineProperty(globalThis, 'indexedDB', before);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

it('rejects a cold Guardian session before accessing the recovery phrase', async () => {
  const { host } = fixture();
  const transport = jest
    .spyOn(network, 'guardianNetwork')
    .mockReturnValue(undefined);
  try {
    await expect(openGuardianFlow(host, 'test', current)).rejects.toThrow(
      /unavailable/
    );
    expect(host.getSeed).not.toHaveBeenCalled();
    expect(mockCreateFlow).not.toHaveBeenCalled();
  } finally {
    transport.mockRestore();
  }
});

it('keeps the Guardian journal encrypted in extension storage and closes failed startup', async () => {
  Object.assign(globalThis.crypto, { subtle: webcrypto.subtle });
  const records: Record<string, string> = {};
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const lock = jest.fn(async (_key, work) => work());
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: lock } },
  });
  const { host } = fixture();
  const { local } = chrome.storage;
  (local.get as jest.Mock).mockImplementation(async (key) => ({
    [key]: records[key],
  }));
  (local.set as jest.Mock).mockImplementation(async (next) =>
    Object.assign(records, next)
  );
  const supplied = { genesis: '0x' + '12'.repeat(32), request: jest.fn() };
  const networkSpy = jest
    .spyOn(network, 'guardianNetwork')
    .mockReturnValue(supplied);
  let check: () => void;
  mockCreateFlow.mockImplementationOnce(async (access, storage, transport) => {
    check = access.check;
    expect(transport).toBe(supplied);
    const vault = access.vault(storage);
    await vault.writeSealed('pending', 'synthetic review');
    expect(await vault.readSealed('pending')).toBe('synthetic review');
    throw Error('synthetic startup failure');
  });
  try {
    await expect(openGuardianFlow(host, 'test', current)).rejects.toThrow(
      'synthetic startup failure'
    );
    expect(() => check()).toThrow(/again/);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(Object.keys(records)).toHaveLength(1);
    expect(Object.keys(records)[0]).toMatch(
      /^pali\.guardian\.v1\.0x[0-9a-f]{64}$/
    );
    expect(JSON.stringify(records)).not.toContain('synthetic review');
    expect(JSON.stringify(records)).not.toContain(phrase);
  } finally {
    networkSpy.mockRestore();
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
