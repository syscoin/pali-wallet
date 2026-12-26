import { INetwork, INetworkType } from '../types/network';

export const NETWORK_SWITCH_REVIEW_CHANGED =
  'PALI_NETWORK_SWITCH_REVIEW_CHANGED';
export const NETWORK_REGISTRATION_CHANGED =
  'Network changed. Please save it again.';
export const NETWORK_REGISTRATION_SWITCHING =
  'PALI_NETWORK_REGISTRATION_SWITCHING';

/** Stable across extension-message serialization, including absent optional fields. */
export const networkRegistrationFingerprint = (
  network: INetwork | null | undefined
): string | undefined =>
  network
    ? JSON.stringify([
        network.kind,
        network.chainId,
        network.slip44,
        network.url,
        network.label,
        network.currency,
        network.explorer ?? null,
        network.apiUrl ?? null,
        network.key ?? null,
        network.default ?? null,
        network.coingeckoId ?? null,
        network.coingeckoPlatformId ?? null,
        ...(network.explorerExplicitlyAbsent ? [true] : []),
        ...(network.utxoBackendChain === undefined
          ? []
          : ['utxoBackendChain', network.utxoBackendChain]),
      ])
    : undefined;

/** Resolve the endpoint pin from the verified registry, including cold-start active copies. */
export function resolvePinnedUtxoBackendChain(
  active: INetwork,
  registered: INetwork | undefined
): string | undefined {
  if (
    active.kind !== INetworkType.Syscoin ||
    registered?.kind !== active.kind ||
    registered.chainId !== active.chainId ||
    registered.slip44 !== active.slip44 ||
    registered.url !== active.url ||
    registered.currency.toLowerCase() !== active.currency.toLowerCase() ||
    (active.utxoBackendChain !== undefined &&
      active.utxoBackendChain !== registered.utxoBackendChain)
  )
    return undefined;
  return registered.utxoBackendChain;
}

/** Project an older active copy into the SDK from its exact registered pin. */
export function withPinnedUtxoBackendChain(
  active: INetwork,
  registered: INetwork | undefined
): INetwork {
  if (active.utxoBackendChain !== undefined) return active;
  const pin = resolvePinnedUtxoBackendChain(active, registered);
  return pin === undefined ? active : { ...active, utxoBackendChain: pin };
}
