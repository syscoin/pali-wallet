import { dataSlice, getAddress } from 'ethers';

import { frameSigningHash, maxFrameGas } from './eip8141Frame.mjs';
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
  const dual = frames[1]?.mode === 3;
  if (
    tx.blobVersionedHashes.length ||
    frames.length !== (deployment || dual ? 5 : 4) ||
    (dual && deployment) ||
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
      ...(dual && { approvalProof: budget(frames[1]) }),
      deploy: deployment ? budget(frames[1]) : { execution: 0n, state: 0n },
      verify: budget(frames.at(-3)),
      rotate: budget(frames.at(-2)),
      send: budget(last),
    },
  };
}

export function frameReplacementFees(source, family, review) {
  const before = source.frames;
  const dual = before[1].mode === 3;
  // A delay binds the original digest, including both fees and witness sizes.
  // The user can still cancel the request with a separate dual authorization.
  if (
    review.guardian?.delay ||
    dual !== (review.approvalSignatureBytes !== undefined) ||
    family.some(
      ({ frames }) =>
        (frames[1].mode === 3) !== dual ||
        (dual && frames.at(-3).data !== before.at(-3).data)
    )
  )
    throw Error('Cannot replace a queued payment or change signing roles.');
  const proofs = before.slice(0, dual ? 2 : 1).map((proof, i) => ({
    ...proof,
    data: dataSlice(proof.data, 0, 64),
    proofLength: BigInt(
      48 + (i ? review.approvalSignatureBytes : review.signatureBytes)
    ),
  }));
  const action = {
    ...before.at(-1),
    target: review.action.target,
    value: review.action.value,
    data: review.action.data,
  };
  const expected = {
    ...source,
    frames: [...proofs, ...before.slice(proofs.length, -1), action],
    maxFee: review.maxFee,
    tip: review.tip,
  };
  if (frameSigningHash(expected) !== review.signingHash)
    throw Error('Replacement changed a protected frame field.');
  const gas = maxFrameGas(expected);
  const bump = (n) => (n === 0n ? 1n : (n * 110n + 99n) / 100n);
  let price = 0n,
    tip = 0n;
  for (const old of family) {
    const oldPrice = old.maxFee / maxFrameGas(old);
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
