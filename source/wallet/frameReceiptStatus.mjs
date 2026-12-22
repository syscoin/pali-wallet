// Only the verifier can distinguish a post-state mismatch from a failed read.
// A rejection must stay a rejection for every signing and retry caller.
export class FrameStateMismatch extends Error {}

export class UnverifiedFrameInclusion extends Error {
  constructor(mismatch, receipt, action, intent) {
    super(mismatch.message);
    this.inclusion = {
      id: receipt.transactionHash,
      sender: receipt.from,
      hash: receipt.blockHash,
      height: BigInt(receipt.blockNumber).toString(),
      action,
    };
    this.intent = intent;
  }
}

export function inclusionNotice({ height }) {
  return `Included in block ${height}. Pali couldn’t verify the account state immediately after this transaction. Do not resend or sign again.`;
}
