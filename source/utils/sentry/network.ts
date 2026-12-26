import { canonicalSentryNetwork } from '../../shared/sentryNetworks';
import { INetworkType } from 'types/network';

import type { SentryNetwork } from './types';

export {
  normalizeSentryServiceUrl,
  SENTRY_NETWORKS,
  validateSentryFeeLimit,
} from '../../shared/sentryNetworks';

export const getSentryNetwork = (network: {
  chainId: number;
  kind?: string;
  slip44?: number;
  utxoBackendChain?: string;
}): Exclude<SentryNetwork, 'regtest'> => {
  if (network.kind !== INetworkType.Syscoin)
    throw new Error('Sentry operations require a Syscoin UTXO network');
  const canonical = canonicalSentryNetwork(network.chainId);
  if (
    canonical &&
    (network.slip44 === undefined ||
      network.slip44 === (canonical === 'mainnet' ? 57 : 1)) &&
    (network.utxoBackendChain === undefined ||
      network.utxoBackendChain === (canonical === 'mainnet' ? 'main' : 'test'))
  )
    return canonical;
  throw new Error('This Syscoin network does not support Sentry management');
};
