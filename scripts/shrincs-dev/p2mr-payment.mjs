import { createHash } from 'node:crypto';
import { Transaction } from 'bitcoinjs-lib';

const bytes = (...parts) => Buffer.concat(parts);
const sha256 = (value) => createHash('sha256').update(value).digest();

function tagged(name, ...parts) {
  const tag = sha256(name);
  return sha256(bytes(tag, tag, ...parts));
}

function leafHash(version, script) {
  return tagged('TapLeaf', Buffer.from([version, script.length]), script);
}

export function paymentOpening(genesisLE, publicKey) {
  if (genesisLE.length !== 32 || publicKey.length !== 48) throw new Error('Invalid payment opening');
  const commitment = tagged('Syscoin/P2MR/SHRINCS/PaymentKey/dev', genesisLE, publicKey);
  const script = bytes(Buffer.from([0x53, 32]), genesisLE, Buffer.from([32]), commitment, Buffer.from([0xac]));
  const tapleaf = leafHash(0xc4, script);
  const sibling = leafHash(0xc0, Buffer.from([0x6a]));
  const root = tagged('TapBranch', ...[sibling, tapleaf].sort(Buffer.compare));
  return {
    script, tapleaf, control: bytes(Buffer.from([0xc5]), sibling),
    scriptPubKey: bytes(Buffer.from([0x52, 32]), root),
  };
}

// Spent outputs must come from the verified parents of all inputs in transaction order.
export function signP2mrPayment(transaction, inputIndex, spentOutputs, genesisLE, signer) {
  if (signer.domain !== 'p2mr') throw new Error('Expected P2MR payment signer');
  const tx = transaction.clone();
  if (tx.version !== 2 || spentOutputs.length !== tx.ins.length || !tx.ins[inputIndex]) {
    throw new Error('Invalid P2MR development transaction');
  }
  const opening = paymentOpening(genesisLE, signer.publicKey);
  if (!opening.scriptPubKey.equals(spentOutputs[inputIndex].script)) {
    throw new Error('Spent output does not commit to this SHRINCS payment leaf');
  }
  if (tx.ins[inputIndex].script.length || tx.ins[inputIndex].witness.length) {
    throw new Error('Expected an unsigned P2MR input');
  }
  const digest = tx.hashForWitnessV1(inputIndex, spentOutputs.map((o) => o.script),
    spentOutputs.map((o) => o.value), Transaction.SIGHASH_DEFAULT, opening.tapleaf);
  const signature = signer.sign(digest);
  tx.setWitness(inputIndex, [signature, signer.publicKey, opening.script, opening.control]);
  return { transaction: tx, digest: Buffer.from(digest) };
}
