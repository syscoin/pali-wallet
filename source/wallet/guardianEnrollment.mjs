import { ZeroAddress, ZeroHash, getAddress, getCreate2Address, hexlify, isHexString } from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { NATIVE_ACCOUNT_FACTORY, prepareNativeAccountAction, prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianProfileFor } from './eip8141PrivateRpc.mjs';
import { pairingBytes, readPairing } from './guardianPairing.mjs';
import { recoveryActionFor } from './guardianRecovery.mjs';
import { guardianRolePath } from './guardianRole.mjs';

const opening = ({ publicKey, salt }) => ({ publicKey: hexlify(publicKey), salt: hexlify(salt) });
const commitment = ({ publicKey, salt }, rotation) => ownerCommitment(5757n, rotation, salt, publicKey);

// A reviewed card describes public keys, never a local derivation or signing
// grant. Rebuild its exact wire bytes against the account chosen in Pali.
function sourceFor(identity, role, source) {
  if (!source) return null;
  if (source.reviewedPair) {
    const { kind, summary, value } = source.reviewedPair;
    const { current, nextCommitment: next, rotation } = value;
    if (Object.keys(source).length !== 1 || kind !== 'pair' || summary.role !== role ||
        summary.invitation !== false || summary.sender !== identity.address ||
        summary.chainId !== identity.chainId || summary.genesis !== identity.genesis ||
        summary.initCodeHash !== identity.initCodeHash || !isHexString(summary.signingHash, 32))
      throw Error('Guardian pairing identity changed');
    const bytes = pairingBytes({ ...identity, role }, { current, next, rotation });
    const remote = readPairing(
      { ...identity, role: role === 'owner' ? 'approver' : 'owner' },
      bytes, false, summary.signingHash
    ).value;
    if (remote.commitment !== value.commitment || remote.nextCommitment !== value.nextCommitment)
      throw Error('Guardian pairing commitment changed');
    return { remote, role };
  }
  const { account, generation, rotation = 0n } = source;
  guardianRolePath(identity.chainId, role, generation, rotation);
  return {
    rotation, role,
    read: (n) => account.guardianOpening(role, generation, n),
  };
}

async function pair(source, rotation, installed) {
  if (!source) throw Error('Missing Guardian role');
  const n = rotation ?? source.remote?.rotation ?? source.rotation;
  const { current, next } = source.remote ? { current: source.remote.current, next: source.remote.nextCommitment } : {
    current: await source.read(n),
    next: await source.read(n + 1n),
  };
  if ((source.remote && source.remote.rotation !== n) ||
      (installed && commitment(current, n) !== installed))
    throw Error('Guardian opening does not match the installed role: ' + source.role);
  return {
    rotation: n,
    current: { ...opening(current), nextSignatureBytes: current.nextSignatureBytes },
    next: source.remote ? next : { ...opening(next), nextSignatureBytes: next.nextSignatureBytes },
  };
}

export async function guardianEnrollment(client, options) {
  const profile = guardianProfileFor(client);
  const { chainId, genesis, initCodeHash } = options;
  const userSalt = hexlify(options.userSalt ?? ZeroHash);
  const address = getAddress(options.address);
  const identity = { address, chainId, genesis, initCodeHash };
  if (chainId !== 5757n || genesis !== client.genesis || !isHexString(initCodeHash, 32) ||
      initCodeHash === ZeroHash || address === ZeroAddress)
    throw Error('Unexpected Guardian deployment');
  const owner = sourceFor(identity, 'owner', options.owner);
  const approver = sourceFor(identity, 'approver', options.approver);
  const replacement = sourceFor(identity, 'approver', options.nextApprover);
  // Recovery changes installed keys, never the CREATE2 birth opening.
  const initialOwner = options.initialOwner ? opening(options.initialOwner)
    : owner?.read && opening(await options.owner.account.guardianOpening('owner', 0n, 0n));
  const birth = initialOwner && prepareNativeAccountDeployment(profile, userSalt, initialOwner, chainId);
  if ((birth && (birth.sender !== address || birth.initCodeHash !== initCodeHash)) ||
      (!birth && options.userSalt !== undefined &&
        getCreate2Address(NATIVE_ACCOUNT_FACTORY, userSalt, initCodeHash) !== address))
    throw Error('Guardian birth does not match the selected account');

  function installed(state, role) {
    if (role === 'owner' && birth)
      return pair(owner, state.rotation, state.commitment ?? birth.initialOwner);
    if (role === 'approver') {
      const g = state.guardian;
      return g.approvalCommitment === ZeroHash
        ? pair(approver)
        : pair(approver, g.approvalRotation, g.approvalCommitment);
    }
    throw Error('Missing Guardian account identity');
  }

  async function card(role, accept) {
    const replacing = role === 'nextApprover';
    const selected = replacing ? replacement : role === 'owner' ? owner : approver;
    if (!selected?.read) throw Error('Select a local Pali account');
    const state = await client.readAccount(address);
    if (accept && accept(state) !== true) return;
    if (replacing && state.guardian.approvalCommitment === ZeroHash)
      throw Error('No installed spending key to replace');
    const keys = replacing ? await pair(selected) : await installed(state, role);
    pairingBytes({ ...identity, role: replacing ? 'approver' : role }, keys);
    return keys;
  }

  async function prepare(input) {
    const { fees, limits, queue, protected: protect, recoveryAction } = input;
    const policy = !input.action && !recoveryAction;
    const cancel = input.action?.kind === 'cancelProtected';
    if (policy ? typeof protect !== 'boolean' : protect !== undefined)
      throw Error('Expected an explicit Guardian policy or transfer');
    let requested;
    if (recoveryAction) {
      requested = recoveryActionFor(client, recoveryAction);
      if (input.action || recoveryAction.sender !== address)
        throw Error('Guardian recovery account changed');
    } else if (policy) {
      requested = {
        kind: 'setGuardianPolicy',
        recovery: getAddress(input.recovery),
        requireSpendingKey: input.requireSpendingKey,
        delay: input.delay,
        maxSingleFee: input.maxSingleFee,
      };
    } else if (cancel) requested = { kind: 'cancelProtected', queuedHash: input.action.queuedHash };
    else if (input.action.kind === 'execute') {
      const { target, value, data } = input.action;
      requested = { kind: 'execute', target: getAddress(target), value, data: hexlify(data) };
    } else throw Error('Expected a typed Guardian operation');
    const management = requested.kind === 'decideRecovery' || requested.kind === 'replaceFrozenGuardian';
    const state = await client.readAccount(address, undefined, true, undefined, requested);
    if (!birth || state.validator !== ZeroAddress || !state.guardian || (state.guardian.frozen && !management))
      throw Error('Guardian action unavailable for this account');
    const dual = state.guardian.approvalCommitment !== ZeroHash;
    if (replacement && (!dual || !protect))
      throw Error('Unexpected replacement spending key');
    if (cancel && (!dual || state.guardian.queuedHash === ZeroHash))
      throw Error('No active Guardian request to cancel');
    if (cancel && requested.queuedHash === undefined) requested.queuedHash = state.guardian.queuedHash;
    if (!!queue !== (!cancel && !management && state.guardian.delay > 0n))
      throw Error('Use explicit queue terms only for an active delay');
    // Only a locally verified recovery approval can select a sole surviving
    // signer. Retirement still needs every installed role.
    const first = requested.signer === 'approver' ? null : await installed(state, 'owner');
    const second = dual && requested.signer !== 'owner'
      ? await installed(state, 'approver') : null;
    let action = requested;
    if (policy) {
      let approvalRotation = 0n, enrollment, approvalCommitment = ZeroHash;
      if (protect) {
        if (second && !replacement) {
          // The approval proof rotates before the policy call executes.
          approvalRotation = second.rotation + 1n;
          approvalCommitment = typeof second.next === 'string' ? second.next : commitment(second.next, approvalRotation);
        } else {
          const target = await pair(second ? replacement : approver);
          approvalRotation = target.rotation;
          enrollment = opening(target.current);
          approvalCommitment = commitment(enrollment, approvalRotation);
        }
      }
      action = {
        ...requested, approvalRotation,
        approvalCommitment,
        ...(enrollment && { approver: enrollment }),
      };
    }
    if (queue) {
      if (!owner.read) throw Error('The queue needs the local owner successor');
      action = {
        kind: 'queueProtected',
        release: {
          action, fees, limits,
          signatureBytes: first.next.nextSignatureBytes,
          nextOwner: opening(await owner.read(first.rotation + 2n)),
        },
      };
    }
    const plan = {
      initialOwner: opening(initialOwner), userSalt, action,
      fees: queue ? queue.fees : fees, limits: queue ? queue.limits : limits,
      ...(first && {
        owner: opening(first.current),
        nextOwner: typeof first.next === 'string' ? first.next : opening(first.next),
        signatureBytes: first.current.nextSignatureBytes,
      }),
      ...(second && {
        approver: opening(second.current),
        nextApprover: typeof second.next === 'string' ? second.next : opening(second.next),
        approvalSignatureBytes: second.current.nextSignatureBytes,
      }),
    };
    const { review } = prepareNativeAccountAction({ ...plan, state, profile }, chainId);
    return { ...plan, expectedSigningHash: review.signingHash };
  }

  return Object.freeze({ card, prepare });
}
