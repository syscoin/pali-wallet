import { dataLength, decodeRlp, encodeRlp, id, isHexString, keccak256, toBeHex } from 'ethers';
import { guardianAccount } from './guardianFrame.mjs';
import { recoveryActionFor } from './guardianRecovery.mjs';
import { guardianRecoveryTerms } from './guardianRequest.mjs';

const budgets = ['proof', 'approvalProof', 'deploy', 'verify', 'rotate', 'send'];
const number = (value) => (value === undefined ? '0x' : toBeHex(BigInt(value)));
const key = (opening) => (opening ? [opening.publicKey, opening.salt] : []);

// A single surviving key approves locally. Only a two-key retirement travels by QR.
function retirement(a) {
  if (a.kind !== 'decideRecovery' || a.approve !== false) throw Error('Expected Guardian retirement');
  return [guardianAccount.getFunction(a.kind).selector, a.module, number(a.epoch), a.proposal, number(a.opensAt)];
}

// Keep only typed public inputs. Rebuilding and comparing the whole record
// also binds the displayed amount, fee and any locally identified token.
export function packGuardianPlan({ kind, value, summary, grant }) {
  const p = JSON.parse(kind === 'request' ? JSON.parse(value).plan : value);
  const a = p.action;
  let call;
  switch (a.kind) {
    case 'execute':
      call = summary.recoveryAction
        ? [a.target, keccak256(a.data)]
        : [a.target, number(a.value), a.data];
      break;
    case 'setGuardianPolicy':
      call = [
        a.recovery,
        a.requireSpendingKey ? '0x01' : '0x00',
        a.approvalCommitment,
        number(a.approvalRotation),
        number(a.delay),
        number(a.maxSingleFee),
      ];
      break;
    case 'decideRecovery':
      call = retirement(a);
      break;
    case 'replaceFrozenGuardian':
      call = [guardianAccount.getFunction(a.kind).selector, a.recovery, number(a.epoch), number(a.deadline)];
      break;
    case 'cancelProtected':
      call = [a.queuedHash];
      break;
    default:
      throw Error('Unsupported Guardian operation');
  }
  const display = id(
    JSON.stringify([
      summary.signingHash,
      summary.asset,
      summary.amount,
      summary.recipient,
      guardianRecoveryTerms(summary),
    ])
  );
  return encodeRlp([
    display,
    p.userSalt,
    key(p.initialOwner),
    key(p.owner),
    key(p.approver),
    summary.ownerSuccessor,
    summary.approvalSuccessor,
    number(p.signatureBytes),
    number(p.approvalSignatureBytes),
    number(p.fees.maxFee),
    number(p.fees.tip),
    budgets.map((name) => {
      const cap = p.limits[name];
      return cap ? [number(cap.execution), number(cap.state)] : [];
    }),
    call,
    ...(grant ? [grant.signature] : []),
  ]);
}

export function unpackGuardianPlan(bytes, expectedSigningHash, queued, client, recoveryAction) {
  // A signed handoff adds at most a stateless owner signature and its RLP prefix.
  if (bytes.length > 2048 + 5777 + 3) throw Error('Oversize Guardian plan');
  const record = decodeRlp(bytes);
  const [
    ,
    userSalt,
    first,
    owner,
    approver,
    nextOwner,
    nextApprover,
    size,
    approvalSize,
    maxFee,
    tip,
    caps,
    call,
    ownerSignature,
  ] = record;
  if (
    !Array.isArray(record) ||
    (record.length === 13 ? bytes.length > 2048 :
      record.length !== 14 || !isHexString(ownerSignature) ||
      dataLength(encodeRlp(record.slice(0, 13))) > 2048) ||
    !isHexString(nextOwner, 32) || !isHexString(nextApprover, 32) ||
    !Array.isArray(caps) ||
    caps.length !== budgets.length ||
    !Array.isArray(call)
  )
    throw Error('Invalid Guardian plan');
  function uint(value) {
    if (!isHexString(value) || value.length > 66) throw Error('Invalid Guardian number');
    return BigInt(value);
  }
  const opening = ([publicKey, salt]) => (publicKey ? { publicKey, salt } : undefined);
  const limits = {};
  for (const [i, name] of budgets.entries()) {
    const [execution, state] = caps[i];
    if (execution)
      limits[name] = {
        execution: uint(execution),
        state: state === '0x' ? undefined : uint(state),
      };
  }
  let action;
  switch (call.length) {
    case 2:
      action = recoveryActionFor(client, recoveryAction);
      if (
        action.kind !== 'execute' ||
        action.target.toLowerCase() !== call[0] ||
        keccak256(action.data) !== call[1]
      )
        throw Error('Different local Guardian operation');
      break;
    case 3:
      action = { kind: 'execute', target: call[0], value: uint(call[1]), data: call[2] };
      break;
    case 6:
      action = {
        kind: 'setGuardianPolicy',
        recovery: call[0],
        requireSpendingKey: call[1] === '0x01',
        approvalCommitment: call[2],
        approvalRotation: uint(call[3]),
        delay: uint(call[4]),
        maxSingleFee: uint(call[5]),
      };
      break;
    case 5:
      action = recoveryActionFor(client, recoveryAction);
      if (queued || encodeRlp(retirement(action)) !== encodeRlp(call))
        throw Error('Different local Guardian retirement');
      break;
    case 4:
      if (queued || call[0] !== guardianAccount.getFunction('replaceFrozenGuardian').selector)
        throw Error('Invalid Guardian replacement');
      action = { kind: 'replaceFrozenGuardian', recovery: call[1], epoch: uint(call[2]), deadline: uint(call[3]) };
      break;
    case 1:
      action = { kind: 'cancelProtected', queuedHash: call[0] };
      break;
    default:
      throw Error('Unsupported Guardian operation');
  }
  return {
    ownerSignature,
    userSalt,
    initialOwner: opening(first),
    owner: opening(owner),
    approver: opening(approver),
    nextOwner,
    nextApprover,
    signatureBytes: Number(uint(size)),
    approvalSignatureBytes: Number(uint(approvalSize)),
    limits,
    fees: { maxFee: uint(maxFee), tip: uint(tip) },
    action,
    expectedSigningHash,
    queued,
  };
}
