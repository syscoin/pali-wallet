import {
  concat,
  dataSlice,
  encodeRlp,
  getAddress,
  getBytes,
  toBeHex,
} from 'ethers';

import { frameSigningHash } from './eip8141Frame.mjs';
import { privateAccountImplementation } from './eip8141PrivateRpc.mjs';

// ownerCommitment() only reads storage in the codehash-pinned implementation.
export const cancelFrameAction = Object.freeze({
  kind: 'execute',
  target: privateAccountImplementation,
  value: 0n,
  data: '0x91ee7961',
});

export function framePaymentTerms(tx, deployment) {
  const frames = tx.frames;
  const last = frames.at(-1);
  if (
    tx.blobVersionedHashes.length ||
    frames.length !== (deployment ? 5 : 4) ||
    frames[0].mode !== 3 ||
    last.mode !== 2 ||
    last.flags !== 0 ||
    !last.target ||
    getAddress(last.target) === getAddress(tx.sender)
  )
    throw Error('Only a signed private payment can be replaced.');
  const budget = (f) => ({ execution: f.executionGas, state: f.stateGas });
  return {
    action: Object.freeze({
      kind: 'execute',
      target: getAddress(last.target),
      value: last.value,
      data: last.data,
    }),
    limits: {
      proof: budget(frames[0]),
      deploy: deployment ? budget(frames[1]) : { execution: 0n, state: 0n },
      verify: budget(frames.at(-3)),
      rotate: budget(frames.at(-2)),
      send: budget(last),
    },
  };
}

// The private v33 pool projects the signed total fee onto the guest's maximum
// gas. Its intrinsic and calldata floor include the entire proof witness, even
// though the signing hash elides those bytes. A stateless replacement can
// therefore require a larger total fee for the same per-gas bid.
function maxGas(tx) {
  const nonce = getBytes(
    concat([
      encodeRlp([]),
      encodeRlp(tx.nonce === 0n ? '0x' : toBeHex(tx.nonce)),
    ])
  );
  const tokens = (bytes) =>
    BigInt(bytes.length + 3 * bytes.reduce((n, b) => n + Number(b !== 0), 0));
  let intrinsic = 12000n + 4n * tokens(nonce),
    floor = 12000n + 64n * BigInt(nonce.length),
    execution = 0n,
    state = 0n;
  for (const f of tx.frames) {
    const bytes = getBytes(f.data);
    const claim = f.mode === 3 ? bytes.subarray(0, 64) : bytes;
    const witness = f.proofLength ?? BigInt(bytes.length - claim.length);
    const externalValue =
      f.value !== 0n &&
      f.target !== null &&
      getAddress(f.target) !== getAddress(tx.sender);
    const overhead = externalValue ? 6475n : 475n;
    intrinsic += overhead + 4n * tokens(claim) + 16n * witness;
    floor += overhead + 64n * (BigInt(claim.length) + witness);
    execution += f.executionGas;
    state += f.stateGas;
  }
  execution += intrinsic;
  return (execution > floor ? execution : floor) + state;
}

export function frameReplacementFees(source, family, review) {
  const before = source.frames;
  const proof = {
    ...before[0],
    data: dataSlice(before[0].data, 0, 64),
    proofLength: BigInt(48 + review.signatureBytes),
  };
  const action = {
    ...before.at(-1),
    target: review.action.target,
    value: review.action.value,
    data: review.action.data,
  };
  const expected = {
    ...source,
    frames: [proof, ...before.slice(1, -1), action],
    maxFee: review.maxFee,
    tip: review.tip,
  };
  if (frameSigningHash(expected) !== review.signingHash)
    throw Error('Replacement changed a protected frame field.');
  const gas = maxGas(expected);
  const bump = (n) => (n === 0n ? 1n : (n * 110n + 99n) / 100n);
  let price = 0n,
    tip = 0n;
  for (const old of family) {
    const oldPrice = old.maxFee / maxGas(old);
    const bumpedPrice = bump(oldPrice);
    const bumpedTip = bump(old.tip < oldPrice ? old.tip : oldPrice);
    if (price < bumpedPrice) price = bumpedPrice;
    if (tip < bumpedTip) tip = bumpedTip;
  }
  if (review.tip < tip || review.tip >= 1n << 128n)
    throw Error(
      'Replacement priority fee per gas must be at least ' +
        tip +
        ' and fit the private pool.'
    );
  if (
    review.maxFee / gas < price ||
    review.maxFee / gas < review.tip ||
    review.maxFee / gas >= 1n << 128n
  )
    throw Error(
      'Replacement total fee cap must be at least ' +
        gas * (price > review.tip ? price : review.tip) +
        ' and fit the private pool.'
    );
  return { minMaxFee: price * gas, minTip: tip };
}
