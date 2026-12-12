// Default network configurations for frontend use
// Matches the structure from sysweb3-keyring but avoids importing it in frontend
import type { INetwork, INetworkType } from '../types/network.ts';

const utxoKind = 'syscoin' as INetworkType.Syscoin;

type DefaultUtxoNetwork = INetwork & {
  kind: INetworkType.Syscoin;
  utxoBackendChain: 'main' | 'test' | 'regtest';
};

export const getSyscoinUTXOMainnetNetwork = (): DefaultUtxoNetwork => ({
  utxoBackendChain: 'main',
  chainId: 57,
  slip44: 57,
  label: 'Syscoin Mainnet',
  coingeckoId: 'syscoin',
  currency: 'sys',
  url: 'https://blockbook.syscoin.org/',
  explorer: 'https://explorer-blockbook.syscoin.org/',
  default: true,
  kind: utxoKind,
});

export const getSyscoinUTXOTestnetNetwork = (): DefaultUtxoNetwork => ({
  utxoBackendChain: 'test',
  chainId: 5700,
  slip44: 1,
  label: 'Syscoin Testnet',
  currency: 'tsys',
  url: 'https://blockbook-dev.syscoin.org/',
  explorer: 'https://explorer-blockbook-dev.syscoin.org/',
  default: false,
  kind: utxoKind,
});

const bitcoinBlockbook = 'https://btc-wusa1.edge.app/';

export const getBitcoinMainnetNetwork = (): DefaultUtxoNetwork => ({
  utxoBackendChain: 'main',
  chainId: 0,
  slip44: 0,
  label: 'Bitcoin',
  coingeckoId: 'bitcoin',
  currency: 'btc',
  url: bitcoinBlockbook,
  explorer: bitcoinBlockbook,
  default: false,
  kind: utxoKind,
});

// Return object mapping chainId to network (matches sysweb3-keyring structure)
export const getDefaultUTXONetworks = (): Record<
  number,
  DefaultUtxoNetwork
> => ({
  57: getSyscoinUTXOMainnetNetwork(),
  // Accounts are grouped by SLIP-44. A development installation must have
  // exactly one registration for test coin type 1.
  ...(process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
    ? {
        31337: {
          kind: utxoKind,
          chainId: 31337,
          slip44: 1,
          currency: 'rsys',
          label: 'Syscoin Regtest',
          utxoBackendChain: 'regtest' as const,
          url: 'http://127.0.0.1:9130/',
          explorer: 'http://127.0.0.1:9130/',
          default: false,
        },
      }
    : { 5700: getSyscoinUTXOTestnetNetwork() }),
  0: getBitcoinMainnetNetwork(),
});
