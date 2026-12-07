import { concat, encodeRlp, getBytes, hexlify, keccak256, sha256, toBeHex } from 'ethers';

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
  if (getBytes(sender).length !== 20 || getBytes(recipient).length !== 20) {
    throw new Error('Payment addresses must be 20 bytes');
  }
  return [uint(chainId), uint(nonce), sender, [
    [uint(3), empty, verifier, [uint(500000), empty], empty, proofData],
    [uint(1), uint(3), empty, [uint(65536), empty], empty, empty],
    [uint(2), empty, recipient, [uint(65536), uint(183600)], uint(value), calldata],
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
