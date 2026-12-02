export const UTXO_REVIEW_FUNDING_CHANGED = 'UTXO_REVIEW_FUNDING_CHANGED';
export const UTXO_FUNDING_UNAVAILABLE = 'UTXO_FUNDING_UNAVAILABLE';

export function isUtxoFundingError(
  code: unknown
): code is
  | typeof UTXO_FUNDING_UNAVAILABLE
  | typeof UTXO_REVIEW_FUNDING_CHANGED {
  return (
    code === UTXO_FUNDING_UNAVAILABLE || code === UTXO_REVIEW_FUNDING_CHANGED
  );
}

/** A local admission refusal describes this attempt only. An earlier submission may still confirm. */
export function utxoAdmissionNotice(failure: unknown) {
  if (
    !failure ||
    typeof failure !== 'object' ||
    !('transactionNotBroadcast' in failure) ||
    failure.transactionNotBroadcast !== true ||
    !('code' in failure)
  )
    return undefined;
  switch (failure.code) {
    case 'UTXO_SIGNED_RECORD_ALREADY_RETAINED':
      if (
        'txid' in failure &&
        typeof failure.txid === 'string' &&
        /^[0-9a-f]{64}$/.test(failure.txid)
      )
        return { key: 'send.utxoAlreadyRecorded', txid: failure.txid } as const;
      return undefined;
    case 'UTXO_SIGNED_RECORD_CAPACITY':
      return { key: 'send.signedStorageFull' } as const;
    case 'UTXO_SIGNED_RECORD_CORRUPT':
    case 'UTXO_SIGNED_RECORD_REOPEN_REQUIRED':
    case 'UTXO_SIGNED_RECORD_CONFLICT':
      return { key: 'send.utxoActivityUnavailable' } as const;
    case 'UTXO_SIGNED_OUTPOINT_PENDING':
      return { key: 'send.utxoReviewedInputsChanged' } as const;
    case 'UTXO_SIGNED_RECORD_CONTEXT_CHANGED':
      return { key: 'transactions.psbtSigningContextChanged' } as const;
    case 'UTXO_SIGNED_REPLACEMENT_CHANGED':
      return { key: 'transactions.utxoReplacement.reviewExpired' } as const;
    default:
      return undefined;
  }
}
