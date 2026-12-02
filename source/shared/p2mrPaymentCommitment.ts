import {
  paymentP2MRRootFromCommitment,
  sentryP2MRAddress,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { SENTRY_NETWORKS } from './sentryNetworks.ts';

/** Return only a commitment that reconstructs this software account on the selected chain. */
export function projectPaymentCommitment(
  account: {
    address?: unknown;
    isImported?: unknown;
    isLedgerWallet?: unknown;
    isSmartAccount?: unknown;
    isTrezorWallet?: unknown;
    paymentCommitment?: unknown;
    xpub?: unknown;
  },
  network?: {
    chainId?: number;
    genesisHash?: string;
    kind?: string;
    slip44?: number;
  }
) {
  const value = account.paymentCommitment;
  if (
    network?.kind !== 'syscoin' ||
    account.isImported !== true ||
    account.isLedgerWallet ||
    account.isTrezorWallet ||
    account.isSmartAccount ||
    account.address !== account.xpub ||
    typeof value !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value) ||
    /^0+$/.test(value)
  )
    return undefined;
  const selected =
    network.chainId === 57 && network.slip44 === 57
      ? SENTRY_NETWORKS.mainnet
      : network.chainId === 5700 && network.slip44 === 1
      ? SENTRY_NETWORKS.testnet
      : undefined;
  if (
    !selected ||
    (network.genesisHash !== undefined &&
      network.genesisHash !== selected.genesisHash)
  )
    return undefined;
  const address = sentryP2MRAddress(
    paymentP2MRRootFromCommitment(selected.genesisHash, value),
    selected.encoding.bech32Hrp
  );
  return address === account.address ? value : undefined;
}
