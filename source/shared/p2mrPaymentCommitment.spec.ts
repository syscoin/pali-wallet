import {
  paymentP2MRKeyCommitment,
  paymentP2MRRoot,
  sentryP2MRAddress,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { projectWalletAccount } from './dappWalletReads';
import { SENTRY_NETWORKS } from './sentryNetworks';

it.each(['mainnet', 'testnet'] as const)(
  'publishes only the owned %s payment commitment',
  (name) => {
    const network = {
      ...SENTRY_NETWORKS[name],
      kind: 'syscoin',
      slip44: name === 'mainnet' ? 57 : 1,
    };
    const publicKey =
      '202122232425262728292a2b2c2d2e2f89fd81fdbb5b94129b14761bdc6bf682';
    const address = sentryP2MRAddress(
      paymentP2MRRoot(network.genesisHash, publicKey),
      network.encoding.bech32Hrp
    );
    const paymentCommitment = paymentP2MRKeyCommitment(
      network.genesisHash,
      publicKey
    );
    const account = {
      address,
      xpub: address,
      isImported: true,
      paymentCommitment,
      publicKey,
      xprv: 'encrypted',
    };
    expect(projectWalletAccount(account, network)).toEqual({
      address,
      xpub: address,
      isImported: true,
      paymentCommitment,
    });
    for (const incorrect of [
      { ...account, paymentCommitment: publicKey },
      { ...account, xpub: 'other' },
      { ...account, isLedgerWallet: true },
    ])
      expect(
        projectWalletAccount(incorrect, network)?.paymentCommitment
      ).toBeUndefined();
    expect(
      projectWalletAccount(account, {
        ...network,
        genesisHash: '00'.repeat(32),
      })?.paymentCommitment
    ).toBeUndefined();
  }
);
