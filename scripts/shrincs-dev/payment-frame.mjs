import { concat, encodeRlp, getBytes, hexlify, keccak256, sha256, toBeHex, toUtf8Bytes, zeroPadValue } from 'ethers';

const empty = '0x';
const zeroMessage = '0x' + '00'.repeat(32);
const verifier = '0x0000000000000000000000000000000000000102';

const uint = (value) => BigInt(value) === 0n ? empty : toBeHex(value);
function checkUint(value, maximum, field) {
  if (typeof value !== 'bigint' || value < 0n || value > maximum) {
    throw new RangeError(`Invalid payment ${field}`);
  }
}
const typed = (fields) => concat(['0x06', encodeRlp(fields)]);

// This development template expects sender code that checks HASCLAIM for
// the registered SHA-256 key and approves both payment and execution.
function paymentFields(payment, proofData) {
  const { chainId, nonce, sender, recipient, value, calldata, maxFee, tip } = payment;
  for (const [name, amount] of Object.entries({ chainId, value, maxFee, tip })) {
    checkUint(amount, (1n << 256n) - 1n, name);
  }
  checkUint(nonce, (1n << 64n) - 2n, 'nonce');
  const sendExecutionGas = payment.sendExecutionGas ?? 65536n;
  checkUint(sendExecutionGas, (1n << 64n) - 1n, 'SEND execution gas');
  if (getBytes(sender).length !== 20 || getBytes(recipient).length !== 20) {
    throw new Error('Payment addresses must be 20 bytes');
  }
  return [uint(chainId), uint(nonce), sender, [
    [uint(3), empty, verifier, [uint(500000), empty], empty, proofData],
    [uint(1), uint(3), empty, [uint(65536), uint(payment.verifyStateGas ?? 0n)], empty, payment.authorization ?? empty],
    [uint(2), empty, recipient, [uint(sendExecutionGas), uint(183600)], uint(value), calldata],
  ], [uint(maxFee), uint(tip)], []];
}

export function signingHash(payment, key, proofLength) {
  if (getBytes(key).length !== 32 || getBytes(key).every((byte) => byte === 0)) {
    throw new Error('Payment claim requires a nonzero 32-byte key');
  }
  if (!Number.isSafeInteger(proofLength) || proofLength < 48) {
    throw new Error('Invalid payment proof length');
  }
  const claim = concat([key, zeroMessage]);
  return keccak256(typed(paymentFields(payment, [claim, uint(proofLength)])));
}

// V32 converts the signed three-frame budgets to one gas limit. Proof contents are
// elided, so their reserved length suffices to quote the limit before signing.
export function ordinaryPaymentGasLimit(payment, key, proofLength) {
  const frames = paymentFields(payment, concat([key, zeroMessage]))[3];
  const fixedData = frames.map(frame => getBytes(frame[5]));
  const dataBytes = proofLength + fixedData.reduce((sum, bytes) => sum + bytes.length, 0);
  const tokens = 4 * proofLength + fixedData.reduce((sum, bytes) =>
    sum + bytes.reduce((total, byte) => total + (byte === 0 ? 1 : 4), 0), 0);
  const base = 12000 + 3 * 475 + (payment.value !== 0n && payment.recipient !== payment.sender ? 6000 : 0);
  const limit = (encoded) => encoded === '0x' ? 0n : BigInt(encoded);
  const budgets = (index) => frames.reduce((sum, frame) => sum + limit(frame[3][index]), 0n);
  const execution = BigInt(base + 4 * tokens) + budgets(0);
  const floor = BigInt(base + 64 * dataBytes);
  return (execution > floor ? execution : floor) + budgets(1);
}

export function encodeSignedPayment(payment, publicKey, signature) {
  if (getBytes(publicKey).length !== 48) throw new Error('Expected 48-byte SHRINCS public key');
  const proof = concat([publicKey, signature]);
  const key = sha256(publicKey);
  const digest = signingHash(payment, key, getBytes(proof).length);
  const witnessHash = keccak256(keccak256(proof));
  const id = keccak256(typed([digest, witnessHash]));
  const raw = typed(paymentFields(payment, concat([key, zeroMessage, proof])));
  return { raw, digest, id };
}

export function signPayment(payment, signer) {
  if (signer.domain !== 'zksys') throw new Error('Expected zkSYS frame signer');
  const publicKey = hexlify(signer.publicKey);
  const key = sha256(publicKey);
  let digest;
  const signature = signer.signPrepared((signatureLength) => {
    digest = signingHash(payment, key, signer.publicKey.length + signatureLength);
    return getBytes(digest);
  });
  const signed = encodeSignedPayment(payment, publicKey, signature);
  if (signed.digest !== digest) throw new Error('Reserved and signed proof lengths differ');
  return signed;
}

const accountTag = sha256(toUtf8Bytes('Syscoin/Frame/SHRINCS/AccountKey/v1'));

export function ownerCommitment(chainId, rotation, salt, publicKey) {
  checkUint(chainId, (1n << 256n) - 1n, 'chain ID');
  checkUint(rotation, (1n << 64n) - 1n, 'rotation');
  if (getBytes(salt).length !== 32 || getBytes(publicKey).length !== 48) {
    throw new Error('Invalid owner opening');
  }
  return sha256(concat([accountTag, accountTag, zeroPadValue(toBeHex(chainId), 32),
    zeroPadValue(toBeHex(rotation), 8), salt, sha256(publicKey)]));
}

// For an installed account the caller supplies the ledger's current commitment.
// Birth instead authenticates the opening against the sender address.
export function signOwnerPayment(payment, signer, salt, successor, installed) {
  const { chainId, nonce, sender } = payment;
  const current = ownerCommitment(chainId, nonce, salt, signer.publicKey);
  if (nonce === 0n) {
    if (installed !== undefined || hexlify(sender) !== '0x' + current.slice(-40)) {
      throw new Error('Invalid account birth opening');
    }
  } else if (installed === undefined || hexlify(installed) !== current) {
    throw new Error('Invalid installed account opening');
  }
  if (hexlify(successor.publicKey) === hexlify(signer.publicKey) || hexlify(successor.salt) === hexlify(salt)) {
    throw new Error('A new owner key and salt are required');
  }
  const next = ownerCommitment(chainId, nonce + 1n, successor.salt, successor.publicKey);
  if (next === zeroMessage || next === current) throw new Error('Invalid successor commitment');
  const authorization = concat([salt, next]);
  return { ...signPayment({ ...payment, authorization }, signer), current, next };
}
