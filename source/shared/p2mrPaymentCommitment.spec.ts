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
      '202122232425262728292a2b2c2d2e2f017bd5a63a0ec4689a6e7ab02a58182b070d7368ea55b5e417bf875eab1a7900';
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
      paymentSignatureSuite: 'shrincs-sha256-v1',
    });
    const root = paymentP2MRRoot(network.genesisHash, publicKey);
    const hd = {
      id: 2,
      address,
      xpub: `p2mrw1:${network.genesisHash}:0:0:${root}:${'aa'.repeat(32)}`,
      isImported: false,
      paymentCommitment,
      paymentKeyDerivation: 'slip27-shrincs-v1',
      paymentProfile: 'p2mr-hd-v1',
      paymentDerivationIndex: 2,
    };
    expect(projectWalletAccount(hd, network)).toEqual({
      id: 2,
      address,
      isImported: false,
      paymentCommitment,
      paymentFundingAddress: address,
      paymentSignatureSuite: 'shrincs-sha256-v1',
    });
    for (const incorrect of [
      { ...account, paymentCommitment: publicKey },
      { ...account, xpub: 'other' },
      { ...account, isLedgerWallet: true },
      { ...hd, isTrezorWallet: true },
      { ...hd, paymentDerivationIndex: 3 },
      { ...hd, paymentProfile: 'shrincs-pending' },
      { ...hd, xpub: hd.xpub.replace(':0:0:', ':1:0:') },
      { ...hd, xpub: hd.xpub.replace(root, 'bb'.repeat(32)) },
      { ...hd, xpub: hd.xpub.slice(0, -1) },
      { ...hd, paymentCommitment: '11'.repeat(32) },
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
