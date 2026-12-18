import { AbiCoder, ZeroAddress, ZeroHash, hexlify, id, isHexString, keccak256 } from 'ethers';

const abi = AbiCoder.defaultAbiCoder();
const types = ['bytes32', 'uint64', 'bytes32', 'uint64', 'uint256', 'bytes32'];
const args = (d) => [d.nextCommitment, d.newRotation, d.nextApproval, d.approvalRotation, d.epoch, d.salt];
export { types as guardianProposalTypes, args as guardianProposalArgs };

export function guardianProposal(chainId, module, account, details) {
  return keccak256(
    abi.encode(['uint256', 'address', 'address', ...types], [chainId, module, account, ...args(details)])
  );
}

export function guardianRecoveryDetails(d) {
  const { nextCommitment, newRotation, nextApproval, approvalRotation, epoch, salt } = d;
  if (
    ![nextCommitment, nextApproval, salt].every((v) => isHexString(v, 32)) ||
    ![newRotation, approvalRotation].every(
      (v) => typeof v === 'bigint' && v >= 0n && v < (1n << 64n) - 1n
    ) ||
    typeof epoch !== 'bigint' ||
    epoch < 0n ||
    epoch >= 1n << 256n ||
    nextCommitment === ZeroHash ||
    hexlify(nextCommitment) === hexlify(nextApproval) ||
    (nextApproval === ZeroHash && approvalRotation !== 0n)
  )
    throw Error('Invalid Guardian recovery replacements');
  return Object.freeze({
    nextCommitment: hexlify(nextCommitment),
    newRotation,
    nextApproval: hexlify(nextApproval),
    approvalRotation,
    epoch,
    salt: hexlify(salt),
  });
}

// An installed, verified module is read at the same canonical block as its account.
export async function readRecoveryState(request, at, account, g, now, chainId) {
  async function read(name, fields) {
    const data = id(name).slice(0, 10);
    const raw = await request('eth_call', [{ to: g.recovery, data }, at]);
    if (!isHexString(raw, 32 * fields.length)) throw Error('Invalid recovery response');
    const values = abi.decode(fields, raw);
    if (abi.encode(fields, values) !== hexlify(raw)) throw Error('Invalid recovery fields');
    return values;
  }
  const [epoch, proposal, readyAt, expiresAt] = await read(
    'recoveryState()', ['uint256', 'bytes32', 'uint96', 'uint96']
  );
  const named = proposal !== ZeroHash;
  const delay = g.delay + g.recoveryDelay;
  if (
    epoch !== g.recoveryEpoch ||
    (named
      ? !readyAt || readyAt < delay || readyAt > now + delay || expiresAt !== readyAt + g.recoveryWindow
      : readyAt || expiresAt)
  )
    throw Error('Unexpected recovery clock');
  let details = null;
  if (named) {
    const [nextCommitment, newRotation, nextApproval, approvalRotation, salt] = await read(
      'currentRequest()', ['bytes32', 'uint64', 'bytes32', 'uint64', 'bytes32']
    );
    details = guardianRecoveryDetails({ nextCommitment, newRotation, nextApproval, approvalRotation, epoch, salt });
    if ((nextApproval === ZeroHash) !== (g.approvalCommitment === ZeroHash) ||
        guardianProposal(chainId, g.recovery, account, details) !== proposal)
      throw Error('Unexpected recovery proposal');
  }
  return Object.freeze({ epoch, proposal, readyAt, expiresAt, details });
}

export function recoveryProgress({ guardian: g, recoveryState: c, timestamp: now }) {
  if (!g || g.recovery === ZeroAddress || !c || c.epoch !== g.recoveryEpoch) return null;
  const named = c.proposal !== ZeroHash;
  const expired = named && now >= c.expiresAt;
  const open = named && now >= c.readyAt && !expired;
  return {
    approvalOpen: g.requireSpendingKey && open,
    retirementOpen: named || g.frozen,
    completionOpen: !g.requireSpendingKey && open,
    expired,
  };
}
