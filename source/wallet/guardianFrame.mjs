import {
  Interface,
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  isHexString,
} from 'ethers';

import { guardianProposalArgs, recoveryOptions, recoveryProgress } from './guardianRecoveryState.mjs';

export const guardianAccount = new Interface([
  'function setGuardianPolicy(address recovery,bool requireSpendingKey,bytes32 approvalCommitment,uint64 approvalRotation,uint48 delay,uint128 maxSingleFee)',
  'function queueProtected(bytes32 signingHash)',
  'function cancelProtected(bytes32 queuedHash)',
  'function decideRecovery(address module,uint256 epoch,bytes32 proposal,uint96 opensAt,bool approve)',
  'function replaceFrozenGuardian(address recovery,uint256 epoch,uint96 deadline)',
  'function rotateBoth(bytes32,bytes32)',
  'function rotateApproval(bytes32)',
]);

function word(value) {
  if (!isHexString(value, 32)) throw new Error('Invalid guardian hash');
  return hexlify(value);
}

function policy(input) {
  const { requireSpendingKey, approvalRotation, delay, maxSingleFee } = input;
  const recovery = getAddress(input.recovery);
  const approvalCommitment = word(input.approvalCommitment);
  const dual = approvalCommitment !== ZeroHash;
  if (
    typeof requireSpendingKey !== 'boolean' ||
    (requireSpendingKey && recovery === ZeroAddress) ||
    typeof approvalRotation !== 'bigint' ||
    approvalRotation < 0n ||
    approvalRotation >= (1n << 64n) - 1n ||
    typeof delay !== 'bigint' ||
    delay < 0n ||
    delay >= 1n << 48n ||
    typeof maxSingleFee !== 'bigint' ||
    maxSingleFee < 0n ||
    maxSingleFee >= 1n << 128n ||
    (dual
      ? maxSingleFee === 0n
      : maxSingleFee !== 0n || approvalRotation !== 0n || delay !== 0n)
  )
    throw new Error('Invalid guardian policy');
  return {
    recovery,
    requireSpendingKey,
    approvalCommitment,
    approvalRotation,
    delay,
    maxSingleFee,
  };
}

export function guardianSnapshot(input) {
  if (input === undefined) return undefined;
  const { frozen, readyAt, freezeUntil = 0n } = input;
  const current = policy(input);
  const queuedHash = word(input.queuedHash);
  if (
    typeof frozen !== 'boolean' ||
    typeof freezeUntil !== 'bigint' || freezeUntil < 0n || freezeUntil >= 1n << 96n ||
    (frozen && (!freezeUntil || queuedHash !== ZeroHash)) ||
    (freezeUntil && (current.recovery === ZeroAddress || current.approvalCommitment === ZeroHash)) ||
    typeof readyAt !== 'bigint' ||
    readyAt < 0n ||
    (queuedHash === ZeroHash ? readyAt !== 0n : !readyAt || !current.delay)
  )
    throw new Error('Invalid guardian state');
  return Object.freeze({
    ...current,
    frozen,
    readyAt,
    singleGuardian: getAddress(input.singleGuardian ?? ZeroAddress),
    recoveryDelay: input.recoveryDelay ?? 0n,
    recoveryWindow: input.recoveryWindow ?? 0n,
    recoveryEpoch: input.recoveryEpoch ?? 0n,
    freezeUntil,
    queuedHash,
  });
}

export function guardianCall(input, sender) {
  const { kind } = input;
  let args;
  switch (kind) {
    case 'setGuardianPolicy':
      args = policy(input);
      if (args.recovery === sender) throw new Error('Invalid recovery module');
      break;
    case 'queueProtected':
      args = { signingHash: word(input.signingHash) };
      break;
    case 'cancelProtected':
      args = { queuedHash: word(input.queuedHash) };
      break;
    case 'replaceFrozenGuardian': {
      const recovery = getAddress(input.recovery);
      const { epoch, deadline } = input;
      if (
        recovery === ZeroAddress || recovery === sender ||
        typeof epoch !== 'bigint' || epoch <= 0n || epoch >= 1n << 256n ||
        typeof deadline !== 'bigint' || deadline <= 0n || deadline >= 1n << 96n
      ) throw Error('Invalid Guardian replacement');
      args = { recovery, epoch, deadline };
      break;
    }
    case 'decideRecovery': {
      const module = getAddress(input.module);
      const { epoch, opensAt, approve } = input;
      if (
        module === ZeroAddress || module === sender ||
        typeof epoch !== 'bigint' || epoch <= 0n || epoch >= 1n << 256n ||
        typeof opensAt !== 'bigint' || opensAt <= 0n || opensAt >= 1n << 96n ||
        typeof approve !== 'boolean'
      ) throw Error('Invalid Guardian decision');
      args = { module, epoch, proposal: word(input.proposal), opensAt, approve };
      break;
    }
    default:
      throw new Error('Unsupported native account action');
  }
  // A freeze without a proposal still permits retiring the installed module.
  if (
    args.signingHash === ZeroHash || args.queuedHash === ZeroHash ||
    (args.proposal === ZeroHash && args.approve !== false)
  )
    throw new Error('Empty guardian action');
  return {
    kind,
    ...args,
    data: guardianAccount.encodeFunctionData(kind, Object.values(args)),
  };
}

export function checkRecoveryDecision(action, state) {
  const { module, epoch, proposal, opensAt, approve, signer, details } = action;
  const { guardian: g, recoveryState: current } = state;
  const progress = recoveryProgress(state);
  const expected = current?.details && guardianProposalArgs(current.details);
  if (
    !progress || typeof state.timestamp !== 'bigint' || typeof approve !== 'boolean' ||
    getAddress(module) !== getAddress(g.recovery) || epoch !== current.epoch ||
    proposal !== current.proposal || opensAt !== (current.readyAt || g.freezeUntil) ||
    (proposal === ZeroHash
      ? details != null
      : !details || !expected || guardianProposalArgs(details).some((v, i) => v !== expected[i])) ||
    (approve
      ? !progress.approvalOpen ||
        !((signer === 'owner' || signer === 'approver') && recoveryOptions(state)[signer])
      : !progress.retirementOpen || signer !== undefined)
  ) throw Error('Guardian decision no longer available. Review the account again.');
}

// Use the chain clock. The next observed block may cross either end of a
// delivery window while the user is reading the approval screen.
export function recheckGuardian(review, observed) {
  const current = guardianSnapshot(observed.guardian);
  if (
    !!current !== !!review.guardian ||
    (current &&
      Object.keys(current).some((key) => current[key] !== review.guardian[key]))
  )
    throw new Error('Native account state changed after review');
  if (review.action.kind === 'decideRecovery')
    return checkRecoveryDecision(review.action, observed);
  checkGuardianWindow(
    current,
    observed.timestamp,
    review.action.kind,
    review.signingHash
  );
}

// The account keeps the last digest after expiry. Follow its chain-time check.
export const guardianReleaseEnd = g => g.readyAt + 7n * 86400n;
export const guardianPending = (g, now) => g.readyAt !== 0n && now < guardianReleaseEnd(g);

export function checkGuardianWindow(guardian, now, kind, digest) {
  if (kind === 'replaceFrozenGuardian') {
    if (!guardian?.frozen || typeof now !== 'bigint' || now >= guardian.freezeUntil)
      throw Error('Guardian freeze is no longer active');
    return;
  }
  if (!guardian?.delay) return;
  if (typeof now !== 'bigint' || now < 0n)
    throw new Error('Missing chain timestamp');
  const pending = guardianPending(guardian, now);
  if (kind === 'queueProtected') {
    if (pending) throw new Error('Protected payment already queued');
  } else if (
    !pending ||
    (kind !== 'cancelProtected' &&
      (now < guardian.readyAt || guardian.queuedHash !== digest))
  ) {
    throw new Error('No matching protected payment in the release window');
  }
}
