import { getBitcoinMainnetNetwork } from '../utils/defaultNetworks.ts';

import type { ChainInfo } from './chainCatalogue';
import type { INetworkType } from '../types/network';
import type { coins } from '@sidhujag/sysweb3-network';

const mainnetBlockbooks = new Map<number, string[]>([
  [0, [getBitcoinMainnetNetwork().url]],
  [2, ['https://ltc-wusa1.edge.app']],
  [20, ['https://dgb-eu1.edge.app']],
  [28, ['https://vtc-wusa1.edge.app']],
]);

/** Default label for a manually discovered, verified coin. */
export function utxoRegistrationDisplayName(
  coin: Pick<(typeof coins)[number], 'coinLabel'>
): string {
  return coin.coinLabel.replace(/ Mainnet$/, '');
}

/** Project public suggestions from the pinned SDK coin table. Endpoints are not verified here. */
export function projectUtxoChainCatalogue(
  table: readonly (typeof coins)[number][]
): ChainInfo[] {
  return table.flatMap((coin) => {
    const chainId = coin.chainId ?? coin.slip44;
    const preferred =
      chainId === coin.slip44 ? mainnetBlockbooks.get(chainId) : undefined;
    const urls = preferred ?? coin.blockchainLink?.url;
    if (!urls?.length) return [];
    // Suite's hosted nodes can serve reads while refusing third-party broadcasts.
    const rpcUrls = (Array.isArray(urls) ? urls : [urls]).filter(
      (url) => !new URL(url).hostname.endsWith('.trezor.io')
    );
    const name = coin.name || coin.coinLabel;
    const icon =
      coin.coinName?.toLowerCase().replace(/\s+/g, '') ||
      coin.coinLabel?.toLowerCase().replace(/\s+/g, '') ||
      coin.shortcut?.toLowerCase() ||
      coin.coinShortcut?.toLowerCase() ||
      '';
    return [
      {
        chain: 'syscoin' as INetworkType.Syscoin,
        chainId,
        chainSlug: coin.shortcut?.toLowerCase(),
        explorers: rpcUrls.map((url) => ({
          name: coin.name,
          standard: 'blockbook',
          url,
        })),
        icon,
        name,
        nativeCurrency: {
          decimals: coin.decimals,
          name: coin.coinName,
          symbol: coin.coinShortcut || coin.shortcut || '',
        },
        networkId: chainId,
        rpc: rpcUrls.map((url) => ({
          isOpenSource: true,
          tracking: 'none',
          url,
        })),
        shortName: coin.shortcut,
        slip44: coin.slip44,
        coinLabel: coin.coinLabel,
        coinShortcut: coin.coinShortcut,
      },
    ];
  });
}
