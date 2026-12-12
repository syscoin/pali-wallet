import { SENTRY_NETWORKS } from '../../shared/sentryNetworks';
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
}): SentryNetwork => {
  if (network.kind !== INetworkType.Syscoin)
    throw new Error('Sentry operations require a Syscoin UTXO network');
  if (network.chainId === SENTRY_NETWORKS.mainnet.chainId) return 'mainnet';
  if (network.chainId === SENTRY_NETWORKS.testnet.chainId) return 'testnet';
  if (
    process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1' &&
    network.chainId === SENTRY_NETWORKS.regtest.chainId &&
    network.slip44 === 1 &&
    network.utxoBackendChain === 'regtest'
  )
    return 'regtest';
  throw new Error('This Syscoin network does not support Sentry management');
};
