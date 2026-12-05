import { coins } from '@sidhujag/sysweb3-network/cjs/coins.js';

import {
  projectUtxoChainCatalogue,
  utxoRegistrationDisplayName,
} from './utxoChainCatalogue';

it('preserves the explicit network identity separately from the derivation coin type', () => {
  const coin = coins.find(
    (entry) => entry.slip44 === 2 && entry.blockchainLink
  )!;
  const [explicit, fallback] = projectUtxoChainCatalogue([
    { ...coin, chainId: 0 },
    { ...coin, chainId: undefined },
  ]);
  expect(explicit).toMatchObject({ chainId: 0, networkId: 0, slip44: 2 });
  expect(fallback).toMatchObject({ chainId: 2, networkId: 2, slip44: 2 });
  expect(explicit.rpc).toEqual(fallback.rpc);
});

it('keeps the verified testnet name distinct from the ordinary coin name', () => {
  expect(utxoRegistrationDisplayName({ coinLabel: 'Syscoin Mainnet' })).toBe(
    'Syscoin'
  );
  expect(utxoRegistrationDisplayName({ coinLabel: 'Syscoin Testnet' })).toBe(
    'Syscoin Testnet'
  );
});

it('offers only Edge for Bitcoin and leaves Namecoin available for a manual URL', () => {
  const networks = projectUtxoChainCatalogue(coins);
  const bitcoin = networks.find((chain) => chain.coinShortcut === 'BTC')!;
  const namecoin = networks.find((chain) => chain.coinShortcut === 'NMC')!;
  const bitcoinUrl = 'https://btc-wusa1.edge.app/';
  expect(bitcoin.rpc.map(({ url }) => url)).toEqual([bitcoinUrl]);
  expect(bitcoin.explorers?.map(({ url }) => url)).toEqual([bitcoinUrl]);
  for (const chain of networks) {
    for (const endpoint of [...chain.rpc, ...(chain.explorers ?? [])]) {
      expect(new URL(endpoint.url).hostname.endsWith('.trezor.io')).toBe(false);
    }
  }
  expect(namecoin.rpc).toEqual([]);
});
