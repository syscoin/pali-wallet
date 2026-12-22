import {
  sentryP2MRAddress,
  sentryP2MRRoot,
  shrincsCollateralOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { SENTRY_NETWORKS } from './sentryNetworks.ts';
import type { SentryKeySummary } from '../wallet/sentryKeyVault.ts';

type KeyIdentity = Pick<
  SentryKeySummary,
  'network' | 'role' | 'scheme' | 'publicKey' | 'bootstrapOwnerRoot'
>;

export function usesSentryP2MR(key: KeyIdentity): boolean {
  return key.scheme === 'shrincs-sha256' && key.role !== 'operator';
}

export function sentryKeyPublicIdentity(key: KeyIdentity): string {
  if (key.role === 'operator' || !usesSentryP2MR(key)) return key.publicKey;
  const network = SENTRY_NETWORKS[key.network];
  return sentryP2MRAddress(
    key.role === 'collateral'
      ? shrincsCollateralOpening(
          network.genesisHash,
          key.publicKey,
          key.bootstrapOwnerRoot
        ).root
      : sentryP2MRRoot(network.genesisHash, key.role, key.publicKey),
    network.encoding.bech32Hrp
  );
}
