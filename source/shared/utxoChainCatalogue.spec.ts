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
  expect(explicit.rpc[0].url).toBe(coin.blockchainLink!.url[0]);
  expect(fallback.rpc[0].url).toBe('https://ltc-wusa1.edge.app');
});

it('keeps the verified testnet name distinct from the ordinary coin name', () => {
  expect(utxoRegistrationDisplayName({ coinLabel: 'Syscoin Mainnet' })).toBe(
    'Syscoin'
  );
  expect(utxoRegistrationDisplayName({ coinLabel: 'Syscoin Testnet' })).toBe(
    'Syscoin Testnet'
  );
});

it.each([
  ['BTC', 'https://btc-wusa1.edge.app/'],
  ['LTC', 'https://ltc-wusa1.edge.app'],
  ['DGB', 'https://dgb-eu1.edge.app'],
  ['VTC', 'https://vtc-wusa1.edge.app'],
])(
  'offers the verified Edge Blockbook for %s reads, sends, and explorer links',
  (symbol, endpoint) => {
    const chain = projectUtxoChainCatalogue(coins).find(
      (entry) => entry.coinShortcut === symbol
    )!;
    expect(chain.rpc.map(({ url }) => url)).toEqual([endpoint]);
    expect(chain.explorers?.map(({ url }) => url)).toEqual([endpoint]);
  }
);

it('filters Suite endpoints and leaves Namecoin available for a manual URL', () => {
  const networks = projectUtxoChainCatalogue(coins);
  const namecoin = networks.find((chain) => chain.coinShortcut === 'NMC')!;
  for (const chain of networks) {
    for (const endpoint of [...chain.rpc, ...(chain.explorers ?? [])]) {
      expect(new URL(endpoint.url).hostname.endsWith('.trezor.io')).toBe(false);
    }
  }
  expect(namecoin.rpc).toEqual([]);
});
