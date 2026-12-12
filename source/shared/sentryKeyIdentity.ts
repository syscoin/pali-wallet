import {
  sentryP2MRAddress,
  sentryP2MRRoot,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { SENTRY_NETWORKS } from './sentryNetworks.ts';
import type { SentryKeySummary } from '../wallet/sentryKeyVault.ts';

type KeyIdentity = Pick<
  SentryKeySummary,
  'network' | 'role' | 'scheme' | 'publicKey'
>;

export function usesSentryP2MR(key: KeyIdentity): boolean {
  return (
    (key.scheme === 'slh-dsa-shake-128s' && key.role !== 'operator') ||
    (key.scheme === 'shrincs-sha256' && key.role === 'owner')
  );
}

export function sentryKeyPublicIdentity(key: KeyIdentity): string {
  if (key.role === 'operator' || !usesSentryP2MR(key)) return key.publicKey;
  const network = SENTRY_NETWORKS[key.network];
  return sentryP2MRAddress(
    sentryP2MRRoot(
      network.genesisHash,
      key.role,
      key.publicKey,
      key.scheme === 'shrincs-sha256' ? 0xc6 : undefined
    ),
    network.encoding.bech32Hrp
  );
}
