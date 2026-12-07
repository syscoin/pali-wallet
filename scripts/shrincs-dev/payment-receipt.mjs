// The paired private ledger serves immutable receipts and tip-only snapshots.
const coinbase = '0x' + '96'.repeat(20);
const word = /^0x[0-9a-f]{64}$/;
function requireThat(value) {
  if (!value)
    throw Error(
      'Private payment receipt did not match the reviewed transaction.'
    );
}
function amount(value) {
  requireThat(
    typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)
  );
  return BigInt(value);
}
export function checkPrivateReceipt({
  receipt,
  stored,
  before,
  destination,
  after,
  destAfter,
  tx,
  id,
  next,
}) {
  for (const key of [
    'transaction_id',
    'parent',
    'height',
    'root',
    'action_success',
    'execution_gas',
    'state_gas',
    'fee_burned',
    'tip',
  ])
    requireThat(receipt[key] === stored[key]);
  requireThat(
    receipt.transaction_id === id &&
      receipt.parent === before.root &&
      receipt.height === before.height + 1 &&
      word.test(receipt.root) &&
      typeof receipt.action_success === 'boolean'
  );
  const gas = amount(receipt.execution_gas) + amount(receipt.state_gas),
    burn = gas * amount(before.base_fee),
    headroom = tx.maxFee - burn;
  requireThat(headroom >= 0n);
  const priority = gas * tx.tip < headroom ? gas * tx.tip : headroom;
  requireThat(
    amount(receipt.fee_burned) === burn && amount(receipt.tip) === priority
  );
  const moved = receipt.action_success ? tx.value : 0n;
  const balanceDelta = (address) =>
    (address === tx.sender ? -burn - priority - moved : 0n) +
    (address === tx.recipient ? moved : 0n) +
    (address === coinbase ? priority : 0n);
  function atReceipt(tip) {
    requireThat(
      Number.isSafeInteger(tip.height) && tip.height >= receipt.height
    );
    if (tip.height > receipt.height) return false;
    requireThat(tip.root === receipt.root);
    return true;
  }
  if (atReceipt(after))
    requireThat(
      after.commitment === next &&
        after.nonce === before.nonce + 1 &&
        amount(after.balance) ===
          amount(before.balance) + balanceDelta(tx.sender)
    );
  if (atReceipt(destAfter))
    requireThat(
      amount(destAfter.balance) ===
        amount(destination.balance) + balanceDelta(tx.recipient)
    );
  return {
    id,
    success: receipt.action_success,
    rotation: before.nonce + 1,
    fee: (burn + priority).toString(),
    root: receipt.root,
  };
}
