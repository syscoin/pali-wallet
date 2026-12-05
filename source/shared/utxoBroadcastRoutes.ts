export const BITCOIN_MAINNET_BLOCKBOOK_URL = 'https://btc1.trezor.io/';

export type UtxoBroadcastBackup = Readonly<{
  kind: 'blockbook' | 'esplora';
  url: string;
}>;

const broadcastRoutes = [
  {
    chainId: 0,
    slip44: 0,
    genesisHash:
      '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
    submissionUrl: BITCOIN_MAINNET_BLOCKBOOK_URL + 'api/v2/sendtx/',
    backup: Object.freeze({
      kind: 'esplora',
      url: 'https://mempool.space/api/tx',
    } as const),
  },
];

/** An explicit custom Blockbook owns its broadcasts, including on Bitcoin. */
export function getUtxoBroadcastBackup(record: {
  readonly owner: {
    readonly chainId: number;
    readonly genesisHash: string;
    readonly slip44: number;
  };
  readonly url: string;
}): UtxoBroadcastBackup | undefined {
  const { owner, url } = record;
  return broadcastRoutes.find(
    (route) =>
      url === route.submissionUrl &&
      owner.chainId === route.chainId &&
      owner.slip44 === route.slip44 &&
      owner.genesisHash === route.genesisHash
  )?.backup;
}
