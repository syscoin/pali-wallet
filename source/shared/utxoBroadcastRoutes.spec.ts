import { getBitcoinMainnetNetwork } from '../utils/defaultNetworks';

import { getUtxoBroadcastBackup } from './utxoBroadcastRoutes';

const bitcoin = getBitcoinMainnetNetwork();
const owner = {
  chainId: bitcoin.chainId,
  genesisHash:
    '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  slip44: bitcoin.slip44!,
};
const url = new URL('api/v2/sendtx/', bitcoin.url).href;

it('selects Esplora only for the shipped Bitcoin mainnet Blockbook', () => {
  expect(getUtxoBroadcastBackup({ url, owner })).toEqual({
    kind: 'esplora',
    url: 'https://mempool.space/api/tx',
  });
});

it.each([
  'https://bitcoin.example/api/v2/sendtx/',
  'http://127.0.0.1:9130/api/v2/sendtx/',
  'https://btc1.trezor.io/custom/api/v2/sendtx/',
  'https://btc1.trezor.io.example/api/v2/sendtx/',
])('keeps a custom Bitcoin endpoint exclusive (%s)', (custom) => {
  expect(getUtxoBroadcastBackup({ url: custom, owner })).toBeUndefined();
});

it.each([{ chainId: 57 }, { slip44: 2 }, { genesisHash: 'aa'.repeat(32) }])(
  'requires the complete Bitcoin registration pin (%j)',
  (other) => {
    expect(
      getUtxoBroadcastBackup({ url, owner: { ...owner, ...other } })
    ).toBeUndefined();
  }
);
