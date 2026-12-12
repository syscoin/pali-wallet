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

// Consult only the inputs observed in this account's current funding snapshot.
export function classifyUtxoQuoteFundingError(
  error: unknown,
  journal: {
    pending: readonly { outpoints: readonly string[]; txid: string }[];
    submitted: ReadonlySet<string>;
  },
  fixed?: {
    amount: number | string;
    collateral: readonly { txid: string; vout: number }[];
    quotedNativeValue: (point: string) => bigint;
  }
) {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === 'TRANSACTION_CREATION_FAILED' &&
    'details' in error &&
    error.details &&
    typeof error.details === 'object' &&
    'code' in error.details &&
    error.details.code === 'PAYMENT_HISTORY_PENDING'
  )
    return Object.assign(
      new Error('Checking SYS change history. Refresh to continue.'),
      {
        code: 'PAYMENT_HISTORY_PENDING',
        transactionNotBroadcast: true,
      }
    );
  if (
    !error ||
    typeof error !== 'object' ||
    !('error' in error) ||
    error.error !== true ||
    !('code' in error) ||
    error.code !== 'INSUFFICIENT_FUNDS'
  )
    return error;

  let excluded: Set<string>;
  if (fixed) {
    // The SDK reports shortfalls in whole-coin units. Some empty selections
    // omit the shortfall; then require the full requested value in reservations.
    const missing = 'shortfall' in error ? error.shortfall : undefined;
    const shortfall =
      typeof missing === 'number' && missing > 0
        ? missing
        : Number(fixed.amount);
    const sats = Math.round(shortfall * 1e8);
    if (!Number.isSafeInteger(sats) || sats <= 0) return error;
    const protectedPoints = new Set(
      fixed.collateral.map(({ txid, vout }) => `${txid.toLowerCase()}:${vout}`)
    );
    excluded = new Set();
    let reserved = BigInt(0);
    for (const record of journal.pending) {
      for (const point of record.outpoints) {
        if (
          excluded.has(point) ||
          protectedPoints.has(point) ||
          journal.submitted.has(point)
        )
          continue;
        const value = fixed.quotedNativeValue(point);
        if (value > BigInt(0)) {
          excluded.add(point);
          reserved += value;
        }
      }
    }
    if (reserved < BigInt(sats)) return error;
  } else {
    if (
      !('excludedNativeOutpoints' in error) ||
      !Array.isArray(error.excludedNativeOutpoints)
    )
      return error;
    excluded = new Set(error.excludedNativeOutpoints);
  }
  const catchingUp = [...excluded].some((point) =>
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
