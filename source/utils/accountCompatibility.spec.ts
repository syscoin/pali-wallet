import { bech32m } from 'bech32';

import { usesP2MRPaymentSigner } from '../shared/p2mrPaymentAddress';
import { p2mrAddressChain } from '../shared/p2mrPublication';
import { INetwork, INetworkType, KeyringAccountType } from 'types/network';

import {
  getFirstCompatibleAccountForNetwork,
  isAccountCompatibleWithNetwork,
} from './accountCompatibility';

const evmNetwork = {
  chainId: 570,
  kind: INetworkType.Ethereum,
  slip44: 60,
} as INetwork;
const utxoNetwork = {
  chainId: 5700,
  kind: INetworkType.Syscoin,
  slip44: 1,
} as INetwork;
const syscoinMainnet = {
  chainId: 57,
  kind: INetworkType.Syscoin,
  slip44: 57,
} as INetwork;
const bitcoinMainnet = {
  chainId: 0,
  kind: INetworkType.Syscoin,
  slip44: 0,
} as INetwork;

describe('isAccountCompatibleWithNetwork', () => {
  const evmAccount = {
    address: '0x940000000000000000000000000000000000052e',
  } as any;
  const utxoAccount = {
    address: 'tsys1qexampleaddress',
    slip44: 1,
  } as any;

  it('keeps UTXO accounts out of EVM account selection', () => {
    expect(
      isAccountCompatibleWithNetwork(
        evmAccount,
        KeyringAccountType.HDAccount,
        evmNetwork
      )
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(
        utxoAccount,
        KeyringAccountType.HDAccount,
        evmNetwork
      )
    ).toBe(false);
  });

  it('keeps witness-v2 accounts on their committed network when SLIP-44 is shared', () => {
    const regtest = { ...utxoNetwork, chainId: 31337 };
    const check = (address: string, network: INetwork) =>
      isAccountCompatibleWithNetwork(
        { address, slip44: 1 },
        KeyringAccountType.Imported,
        network
      );
    expect(check('bcrt1zexample', regtest)).toBe(true);
    expect(check('bcrt1zexample', { ...utxoNetwork, chainId: 10000 })).toBe(
      true
    );
    expect(
      isAccountCompatibleWithNetwork(
        {
          address: 'bcrt1zexample',
          slip44: 1,
          paymentSuite: 'regtest-shrincs',
        },
        KeyringAccountType.Imported,
        { ...utxoNetwork, chainId: 10000 }
      )
    ).toBe(false);
    expect(check('tsys1zexample', regtest)).toBe(false);
  });

  it('keeps EVM accounts out of UTXO account selection', () => {
    expect(
      isAccountCompatibleWithNetwork(
        utxoAccount,
        KeyringAccountType.HDAccount,
        utxoNetwork
      )
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(
        evmAccount,
        KeyringAccountType.HDAccount,
        utxoNetwork
      )
    ).toBe(false);
  });

  it('only exposes smart accounts on their EVM chain', () => {
    const smartAccount = {
      ...evmAccount,
      smartAccount: { chainId: evmNetwork.chainId },
    } as any;

    expect(
      isAccountCompatibleWithNetwork(
        smartAccount,
        KeyringAccountType.SmartAccount,
        evmNetwork
      )
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(
        smartAccount,
        KeyringAccountType.SmartAccount,
        { ...evmNetwork, chainId: 1 }
      )
    ).toBe(false);
    expect(
      isAccountCompatibleWithNetwork(
        smartAccount,
        KeyringAccountType.SmartAccount,
        utxoNetwork
      )
    ).toBe(false);
  });

  it('keeps accounts isolated between exact UTXO networks', () => {
    const syscoinAccount = {
      address: 'sys1qexampleaddress',
      slip44: 57,
    } as any;
    const bitcoinAccount = {
      address: 'bc1qexampleaddress',
      slip44: 0,
    } as any;

    expect(
      isAccountCompatibleWithNetwork(
        syscoinAccount,
        KeyringAccountType.HDAccount,
        syscoinMainnet
      )
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(
        bitcoinAccount,
        KeyringAccountType.HDAccount,
        syscoinMainnet
      )
    ).toBe(false);
    expect(
      isAccountCompatibleWithNetwork(
        bitcoinAccount,
        KeyringAccountType.HDAccount,
        bitcoinMainnet
      )
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(
        syscoinAccount,
        KeyringAccountType.HDAccount,
        bitcoinMainnet
      )
    ).toBe(false);
  });
});

describe('getFirstCompatibleAccountForNetwork', () => {
  it('preserves bucket and account priority while skipping incompatible records', () => {
    const hd = {
      id: 2,
      address: '0x2222222222222222222222222222222222222222',
    } as any;
    const imported = {
      id: 0,
      address: '0x3333333333333333333333333333333333333333',
    } as any;
    const smart = {
      id: 0,
      address: '0x4444444444444444444444444444444444444444',
      smartAccount: { chainId: 1 },
    } as any;
    const accounts = {
      Ledger: undefined,
      SmartAccount: { 0: smart },
      HDAccount: { 2: hd },
      Imported: { 0: imported },
    };
    expect(getFirstCompatibleAccountForNetwork(accounts, evmNetwork)).toEqual({
      account: hd,
      id: 2,
      type: KeyringAccountType.HDAccount,
    });
    expect(
      getFirstCompatibleAccountForNetwork(accounts, {
        ...evmNetwork,
        chainId: 1,
      })
    ).toEqual({ account: smart, id: 0, type: KeyringAccountType.SmartAccount });
    expect(
      getFirstCompatibleAccountForNetwork(
        { Imported: { 0: imported } },
        evmNetwork
      )?.account
    ).toBe(imported);
    expect(
      getFirstCompatibleAccountForNetwork(accounts, utxoNetwork)
    ).toBeNull();
  });
});

describe('shared Bitcoin and Syscoin regtest witness program', () => {
  it('requires both the isolated registration and authenticated custody marker', () => {
    const address = bech32m.encode('bcrt', [
      2,
      ...bech32m.toWords(Buffer.alloc(32, 7)),
    ]);
    const sys = { chainId: 31337, slip44: 1, kind: 'syscoin' };
    const bitcoin = { ...sys, chainId: 10000 };
    const watch = { address, xpub: address };
    const owned = { ...watch, paymentSuite: 'regtest-shrincs' };
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      EXPO_PUBLIC_PALI_SHRINCS_REGTEST: '1',
    });
    try {
      expect(p2mrAddressChain(address, bitcoin.chainId)).toBeUndefined();
      expect(p2mrAddressChain(address, sys.chainId)).toBe(31337);
      expect(usesP2MRPaymentSigner('Imported', watch, sys)).toBe(false);
      expect(usesP2MRPaymentSigner('Imported', owned, bitcoin)).toBe(false);
      expect(usesP2MRPaymentSigner('Imported', owned, sys)).toBe(true);
      process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = '0';
      expect(usesP2MRPaymentSigner('Imported', owned, sys)).toBe(false);
    } finally {
      env.restore();
    }
  });
});

it('isolates test coin HD accounts by chain when their mnemonic identities match', () => {
  const previous = process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
  process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = '1';
  try {
    const common = {
      address: '',
      slip44: 1,
      paymentIdentity: 'ab'.repeat(32),
      paymentProfile: 'shrincs-pending' as const,
    };
    const regtest = { ...utxoNetwork, chainId: 31337 };
    const privateAccount = {
      ...common,
      paymentSuite: 'regtest-shrincs' as const,
    };
    expect(
      isAccountCompatibleWithNetwork(privateAccount, 'HDAccount', utxoNetwork)
    ).toBe(false);
    expect(
      isAccountCompatibleWithNetwork(privateAccount, 'HDAccount', regtest)
    ).toBe(true);
    expect(
      isAccountCompatibleWithNetwork(common, 'HDAccount', utxoNetwork)
    ).toBe(true);
    expect(isAccountCompatibleWithNetwork(common, 'HDAccount', regtest)).toBe(
      false
    );
    expect(
      isAccountCompatibleWithNetwork(common, 'HDAccount', syscoinMainnet)
    ).toBe(false);
  } finally {
    if (previous === undefined)
      delete process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
    else process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = previous;
  }
});
