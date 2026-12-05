export const UTXO_NETWORK_CATCHING_UP = 'UTXO_NETWORK_CATCHING_UP';

export const utxoNetworkCatchingUpError = () =>
  Object.assign(
    new Error(
      'The network is still updating your previous transaction. Please try again shortly.'
    ),
    { code: UTXO_NETWORK_CATCHING_UP, transactionNotBroadcast: true }
  );

export const UTXO_REVIEW_FUNDING_CHANGED = 'UTXO_REVIEW_FUNDING_CHANGED';
export const UTXO_FUNDING_UNAVAILABLE = 'UTXO_FUNDING_UNAVAILABLE';

export const UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED =
  'UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED';

// The SDK reports the native outputs it actually discarded from this sweep.
// Other local reservations and protected collateral do not explain an empty wallet.
export function classifyUtxoSweepFundingError(
  error: unknown,
  journal: {
    pending: readonly { outpoints: readonly string[]; txid: string }[];
    submitted: ReadonlySet<string>;
  }
) {
  if (
    !error ||
    typeof error !== 'object' ||
    !('error' in error) ||
    error.error !== true ||
    !('code' in error) ||
    error.code !== 'INSUFFICIENT_FUNDS' ||
    !('excludedNativeOutpoints' in error) ||
    !Array.isArray(error.excludedNativeOutpoints)
  )
    return error;

  const excluded = new Set(error.excludedNativeOutpoints);
  const catchingUp = error.excludedNativeOutpoints.some((point) =>
    journal.submitted.has(point)
  );
  const pending = journal.pending.filter((record) =>
    record.outpoints.some(
      (point) => excluded.has(point) && !journal.submitted.has(point)
    )
  );
  if (pending.length)
    return Object.assign(
      new Error(
        'Check your previous transaction in Activity before sending again.'
      ),
      {
        code: UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED,
        transactionNotBroadcast: true,
        ...(pending.length === 1 && !catchingUp
          ? { txid: pending[0]!.txid }
          : {}),
      }
    );
  if (catchingUp) return utxoNetworkCatchingUpError();
  return error;
}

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
