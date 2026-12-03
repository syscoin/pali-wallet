import type { INetworkType, KeyringAccountType } from 'types/network';

import type { UtxoFeeReview } from './syscoinPsbtValues';

/** Extension-owned account/network authorization for a PSBT approval. */
export interface IUtxoSigningContext {
  account: {
    address: string;
    id: number;
    type: KeyringAccountType;
    xpub: string;
  };
  chainId: number;
  kind: INetworkType;
  rpcUrl: string;
  slip44: number;
}

export const UTXO_SIGNING_CONTEXT_CHANGED = 'PALI_PSBT_SIGNING_CONTEXT_CHANGED';

/** Browser-owned approval lifetime. The capability stays in the worker. */
export type UtxoDappSigningAuthority = Readonly<{
  assertCurrent: () => void;
  signal: AbortSignal;
}>;

/** Exact fee and unsigned transaction attested by this worker for its current scope. */
export type UtxoWalletFeeReview = UtxoFeeReview &
  Readonly<{ approvalTag: string; singleInputValue?: string }>;

export const isUtxoWalletFeeReview = (
  value: unknown
): value is UtxoWalletFeeReview => {
  if (!value || typeof value !== 'object') return false;
  const { approvalTag, feeSatoshis, singleInputValue, unsignedHash } =
    value as Partial<UtxoWalletFeeReview>;
  return (
    typeof approvalTag === 'string' &&
    approvalTag.length === 64 &&
    /^[\da-f]{64}$/.test(approvalTag) &&
    typeof feeSatoshis === 'string' &&
    /^(0|[1-9]\d{0,19})$/.test(feeSatoshis) &&
    (singleInputValue === undefined ||
      (typeof singleInputValue === 'string' &&
        /^(0|[1-9]\d{0,19})$/.test(singleInputValue))) &&
    typeof unsignedHash === 'string' &&
    unsignedHash.length === 64 &&
    /^[\da-f]{64}$/.test(unsignedHash)
  );
};
