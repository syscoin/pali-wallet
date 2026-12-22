// Present verified review data, not raw transaction envelopes. Keep unsupported
// formats in their existing review rather than guessing which frame sends funds.
type Summary = Readonly<Record<string, unknown>>;
type Row = { label: string; value: string };

export function framePaymentReview(kind: string, summary: Summary) {
  if (kind !== 'native-frame' && kind !== 'native-frame-replacement')
    return undefined;
  const primary: Row[] = [];
  const details: Row[] = [];
  const add = (rows: Row[], key: string, label: string) => {
    const value = summary[key];
    if (typeof value === 'string') rows.push({ label, value });
    else if (typeof value === 'number' && Number.isSafeInteger(value))
      rows.push({ label, value: String(value) });
  };
  add(primary, 'sender', 'From');
  add(primary, 'recipient', 'To');
  add(primary, 'amount', 'Amount (base units)');
  add(primary, 'totalFeeCap', 'Maximum fee (base units)');
  if (summary.expectedFeeAsset === 'zkSYS') {
    primary.push({ label: 'Estimated fee source', value: 'zkSYS gas tank' });
  } else if (summary.expectedFeeAsset === 'SYS') {
    primary.push({ label: 'Estimated fee source', value: 'SYS balance' });
  }
  // Data is part of what the user is approving, not authentication metadata.
  if (summary.calldata !== '0x') add(primary, 'calldata', 'Call data');
  add(primary, 'originalRecipient', 'Original recipient');
  add(primary, 'originalAmount', 'Original amount (base units)');
  if (summary.originalCalldata !== '0x')
    add(primary, 'originalCalldata', 'Original call data');
  add(primary, 'previousTotalFeeCap', 'Previous maximum fee (base units)');
  add(details, 'originalTransaction', 'Original transaction');
  add(details, 'previousPriorityFeePerGas', 'Previous priority fee per gas');
  add(details, 'priorityFeePerGas', 'Priority fee per gas');
  add(details, 'genesis', 'Network genesis');
  add(details, 'nonce', 'Nonce');
  add(details, 'rotation', 'Rotation');
  add(details, 'successor', 'Proposed successor commitment');
  add(details, 'signatureBytes', 'Signature size (bytes)');
  add(details, 'executionAndStateGas', 'Execution and state gas');
  add(details, 'signingHash', 'Signing hash');

  return {
    // Do not call an unknown payload a transfer.
    intent:
      summary.originalRecipient !== undefined
        ? 'Cancel payment'
        : summary.calldata === '0x'
        ? 'Send native funds'
        : 'Contract call',
    primary,
    details,
  };
}

// The intent projector is optional on older private nodes and never inferred
// from RPC transaction "to", verifier calldata, or a tx-id-only journal row.
export function frameActivity(intent: unknown) {
  if (!intent || typeof intent !== 'object' || !('kind' in intent))
    return undefined;
  if (
    intent.kind !== 'native-frame' ||
    !('sender' in intent) ||
    typeof intent.sender !== 'string' ||
    !('actions' in intent) ||
    !Array.isArray(intent.actions) ||
    intent.actions.length !== 1
  )
    return undefined;
  const [action] = intent.actions;
  if (
    !action ||
    typeof action.to !== 'string' ||
    typeof action.value !== 'string' ||
    typeof action.data !== 'string'
  )
    return undefined;
  const title =
    action.kind === 'native-transfer'
      ? 'Native transfer'
      : action.kind === 'contract-call'
      ? 'Contract call'
      : action.kind === 'account-action'
      ? 'Account security update'
      : undefined;
  if (!title) return undefined;
  return {
    title,
    status:
      action.status === 'failed'
        ? 'Action reverted'
        : action.status === 'skipped'
        ? 'Action skipped'
        : action.status === 'success'
        ? 'Action succeeded'
        : action.status === 'pending'
        ? 'Pending'
        : 'Status unavailable',
    sender: intent.sender,
    recipient: action.to as string,
    amount: action.value as string,
    data: action.data as string,
    rotationConfirmed:
      'rotationStatus' in intent && intent.rotationStatus === 'success',
  };
}
