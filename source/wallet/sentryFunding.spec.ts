jest.unmock('syscoinjs-lib');
import {
  boundCollateralP2MRRoot,
  sentryColdKeyCommitment,
  sentryCollateralRootFromCommitment,
  sentryP2MRAddress,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { SENTRY_NETWORKS } from '../shared/sentryNetworks';

import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';

const url = 'https://blockbook.invalid';

const scope = {
  address: 'selected-address',
  kind: 'wallet',
  url,
  xpub: 'selected-xpub',
} as const;

const reply = (source: string, body: string, status = 200) => {
  const response = new Response(body, { status });
  Object.defineProperty(response, 'url', { value: source });
  return response;
};

describe.each(['mainnet', 'testnet'] as const)(
  'payment funding on %s',
  (paymentNetwork) => {
    const {
      genesisHash,
      encoding: { bech32Hrp },
    } = SENTRY_NETWORKS[paymentNetwork];
    const receiveRoot = '11'.repeat(32);
    const changeRoot = '22'.repeat(32);
    const receiveAddress = sentryP2MRAddress(receiveRoot, bech32Hrp);
    const changeAddress = sentryP2MRAddress(changeRoot, bech32Hrp);
    const coldCommitment = sentryColdKeyCommitment(
      genesisHash,
      '33'.repeat(48)
    );
    const boundAddress = sentryP2MRAddress(
      boundCollateralP2MRRoot(genesisHash, coldCommitment, '44'.repeat(32)),
      bech32Hrp
    );
    const unboundAddress = sentryP2MRAddress(
      sentryCollateralRootFromCommitment(genesisHash, coldCommitment),
      bech32Hrp
    );
    const paymentDescriptor = `p2mrw1:${genesisHash}:3:9:${receiveRoot}:${changeRoot}`;
    const utxo = (tag: string, address?: string, path?: string) => ({
      txid: tag.repeat(64),
      vout: 0,
      value: '10000000000000', // A normal payment can also be exactly 100,000 SYS.
      ...(address && { address }),
      ...(path && { path }),
    });

    const core = jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/transactions/syscoin-core.js'
    ).SyscoinTransactionsCore;
    const windowRow = {
      descriptor: paymentDescriptor,
      receive: [{ address: receiveAddress, index: 3 }],
      change: [{ address: changeAddress, index: 9 }],
    };
    const valid = utxo('a', receiveAddress, 'p2mr/0/3');
    const other = utxo('b', changeAddress, 'p2mr/1/9');
    async function eligible(rows: ReturnType<typeof utxo>[]) {
      const controller = new AbortController();
      const read = createOwnedUtxoBlockbookRead(
        {
          ...scope,
          paymentNetwork,
          address: receiveAddress,
          xpub: paymentDescriptor,
        },
        controller.signal,
        () => undefined,
        async (src) => reply(String(src), JSON.stringify(rows))
      );
      return core.prototype.paymentWindowUtxos.call(
        {},
        {
          assertCurrent: () => undefined,
          network: { url },
          transport: { fetch: read.fetch, signal: controller.signal },
        },
        async () => [windowRow],
        async () => []
      );
    }
    it('keeps spendable payments while ignoring collateral on the same response', async () => {
      const result = await eligible([
        utxo('c', boundAddress, 'p2mr/0/3'),
        valid,
        other,
        utxo('d', unboundAddress, 'p2mr/1/9'),
      ]);
      expect(result.utxos).toMatchObject([valid, other]);
    });
    it.each([
      ['duplicate outpoint', utxo('a', boundAddress, 'p2mr/0/3')],
      ['conflicting path', utxo('e', receiveAddress, 'p2mr/0/0')],
      ['missing address', utxo('f')],
    ])('rejects a %s', async (_name, invalid) => {
      await expect(
        eligible([valid, other, invalid as ReturnType<typeof utxo>])
      ).rejects.toThrow();
    });
  }
);
