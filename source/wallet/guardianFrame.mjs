import {
  Interface,
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  isHexString,
} from 'ethers';

export const guardianAccount = new Interface([
  'function setGuardianPolicy(address recovery,bool requireSpendingKey,bytes32 approvalCommitment,uint64 approvalRotation,uint48 delay,uint128 maxSingleFee)',
  'function queueProtected(bytes32 signingHash)',
  'function cancelProtected(bytes32 queuedHash)',
  'function approveRecovery(bytes32 proposal)',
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
  const { frozen, readyAt } = input;
  const current = policy(input);
  const queuedHash = word(input.queuedHash);
  if (
    typeof frozen !== 'boolean' ||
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
    replacementAt: input.replacementAt ?? 0n,
    queuedHash,
    recoveryConsent: word(input.recoveryConsent),
    consentProposal: word(input.consentProposal ?? ZeroHash),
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
    case 'approveRecovery':
      args = { proposal: word(input.proposal) };
      break;
    default:
      throw new Error('Unsupported native account action');
  }
  if (args.signingHash === ZeroHash || args.queuedHash === ZeroHash || args.proposal === ZeroHash)
    throw new Error('Empty guardian action');
  return {
    kind,
    ...args,
    data: guardianAccount.encodeFunctionData(kind, Object.values(args)),
  };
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
  checkGuardianWindow(
    current,
    observed.timestamp,
    review.action.kind,
    review.signingHash
  );
}

export function checkGuardianWindow(guardian, now, kind, digest) {
  if (kind === 'replaceFrozenGuardian') {
    if (!guardian?.frozen || !guardian.replacementAt ||
        typeof now !== 'bigint' || now < guardian.replacementAt)
      throw Error('Guardian replacement delay pending');
    return;
  }
  if (!guardian?.delay || kind === 'approveRecovery') return;
  if (typeof now !== 'bigint' || now < 0n)
    throw new Error('Missing chain timestamp');
  const pending =
    guardian.readyAt !== 0n && now < guardian.readyAt + 7n * 86400n;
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
