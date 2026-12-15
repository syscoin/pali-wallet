import { ZeroAddress, ZeroHash, concat, getAddress, hexlify, id, isHexString, keccak256, randomBytes } from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { prepareNativeAccountAction } from './eip8141NativeAccount.mjs';
import { enrollmentOwnerDigest, readEnrollmentChallenge, verifyEnrollmentProof } from './guardianEnrollmentProof.mjs';
import { acceptanceDigest, verifyAcceptance } from './guardianAcceptance.mjs';
import { guardianProfileFor } from './eip8141PrivateRpc.mjs';
import { guardianScopeFor } from './guardianDevice.mjs';
import { guardianProposal, guardianRecoveryDetails } from './guardianRecoveryState.mjs';
import { guardianCall, recheckGuardian } from './guardianFrame.mjs';
import { guardianRolePath } from './guardianRole.mjs';
import { quoteFrameFunding } from './nativeFrameFunding.mjs';
import { frameSlotSize, guardianPosition } from './privateFrameSlots.ts';

const chainId = 5757n;
const same = (a, b) => a?.publicKey === b?.publicKey && a?.salt === b?.salt;
const next = (key) => ({ ...key, rotation: key.rotation + 1n });

function matchesSuccessor(key, local, proposed, plan) {
  if (typeof proposed !== 'string') return same(local, proposed);
  for (const current of [plan.owner, plan.approver]) {
    if (!current || current.publicKey === local.publicKey || current.salt === local.salt) return false;
  }
  return ownerCommitment(chainId, key.rotation + 1n, local.salt, local.publicKey) === proposed;
}

// Both transports carry exactly the same reviewed, public data. The WebView
// uses JSON, so preserve uint64 rotations and fee amounts without Number.
export const packGuardian = (input) =>
  JSON.stringify(input, (_, value) => typeof value === 'bigint' ? { uint: String(value) } : value);
export const unpackGuardian = (input) =>
  JSON.parse(input, (_, value) =>
    typeof value?.uint === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value.uint)
      ? BigInt(value.uint) : value);

// Rebuild the exact Frame in custody. A bare digest, even with a valid key
// path, is not an authorization to spend a leaf.
export async function checkedGuardianJob(job, opening) {
  const { key, state, plan, profile, index, digest } = job;
  guardianPosition(key);
  if (job.replacement) {
    const details = guardianRecoveryDetails(job.replacement);
    const { guardian: g, address, genesis, challenge } = job;
    const owner = key.role === 'owner';
    const { publicKey, salt } = await opening(key);
    if (index !== null || key.generation !== 0n || (!owner && key.role !== 'approver') ||
        !isHexString(genesis, 32) || !isHexString(challenge, 32) || g.recovery === ZeroAddress ||
        g.recoveryEpoch !== details.epoch || (g.approvalCommitment === ZeroHash) !== (details.nextApproval === ZeroHash) ||
        key.rotation !== (owner ? details.newRotation : details.approvalRotation) ||
        ownerCommitment(chainId, key.rotation, salt, publicKey) !== (owner ? details.nextCommitment : details.nextApproval))
      throw Error('Check the replacement key and recovery policy again.');
    const proposal = guardianProposal(chainId, g.recovery, address, details);
    const policy = guardianCall({ ...g, kind: 'setGuardianPolicy' }, address);
    return { publicKey, signingHash: keccak256(concat([
      id('Pali/zkSYS/Guardian/receiving-key/v1'), genesis, challenge, proposal, keccak256(policy.data), id(key.role),
    ])) };
  }
  if (job.invite) return { signingHash: acceptanceDigest(job, await opening(key)) };
  if (job.enrollment) {
    const owner = key.role === 'owner';
    if (index !== null || key.generation !== 0n ||
        (owner ? !job.identity.approverAddress || key.rotation !== job.external?.rotation
          : key.role !== 'approver' || key.rotation !== state.nonce))
      throw Error('Invalid Guardian enrollment signer');
    const approval = { role: 'approver', generation: 0n, rotation: state.nonce };
    const local = { rotation: approval.rotation, current: await opening(approval) };
    const proof = readEnrollmentChallenge(job.identity, state, local, job.enrollment);
    return { signingHash: owner
      ? enrollmentOwnerDigest(job.enrollment, job.external, await opening(key)) : proof.digest };
  }
  const { review } = prepareNativeAccountAction({ ...plan, profile, state }, chainId);
  const owner = key.role === 'owner';
  const size = owner ? review.signatureBytes : review.approvalSignatureBytes;
  if (!review.guardian || state.validator !== ZeroAddress ||
      !['execute', 'queueProtected', 'cancelProtected', 'setGuardianPolicy', 'decideRecovery', 'replaceFrozenGuardian'].includes(plan.action.kind) ||
      (owner && plan.action.signer === 'approver') ||
      (owner ? review.rotation : review.guardian.approvalRotation) !== key.rotation ||
      review.sender !== job.address || review.initCodeHash !== job.initCodeHash ||
      review.signingHash !== digest || size !== frameSlotSize(index) ||
      !same(await opening(key), owner ? plan.owner : plan.approver) ||
      !matchesSuccessor(key, await opening(next(key)), owner ? plan.nextOwner : plan.nextApprover, plan))
    throw Error('Guardian authorization does not match local custody');
  return review;
}

export function guardianCustody({ opening, sign, backup, slots, active }) {
  const indexFor = async (key) =>
    key.role === 'guardian' ? null : (await slots?.guardianNext(backup, key)) ?? null;

  async function guardianOpening(role, generation, rotation) {
    active();
    guardianRolePath(chainId, role, generation, rotation);
    const key = { role, generation, rotation };
    const { publicKey, salt } = await opening(key);
    const nextSignatureBytes = frameSlotSize(await indexFor(key));
    active();
    return Object.freeze({ publicKey, salt, nextSignatureBytes });
  }

  function guardianDevice(client, options) {
    active();
    const profile = guardianProfileFor(client);
    const { role, generation, genesis, initCodeHash, current, approve, verify, token } = options;
    const address = getAddress(options.address);
    guardianPosition({ role, generation, rotation: 0n });
    if (options.chainId !== chainId || client.genesis !== genesis ||
        ![current, approve, verify].every((f) => typeof f === 'function'))
      throw Error('Invalid Guardian enrollment');
    // Repeated QR previews have no signing authority. Only a live callback
    // in the original review may consume the explicitly approved scope.
    const previews = new WeakMap();
    let approved, used = false;
    const permitted = async (scope) => {
      active();
      const ok = (await current(scope)) === true;
      active();
      return ok;
    };
    return Object.freeze({
      role, address, chainId, genesis, initCodeHash, verify, token,
      async confirmReplacement(replacement, guardian, challenge = hexlify(randomBytes(32))) {
        if (used || !await permitted(replacement)) throw Error('Review the replacement keys first.');
        used = true;
        const rotation = role === 'owner' ? replacement.newRotation : replacement.approvalRotation;
        const job = { replacement, guardian, address, genesis, challenge,
          key: { role, generation, rotation }, index: null };
        const { publicKey, signingHash } = await checkedGuardianJob(job, opening);
        if (await approve(replacement) !== true || !await permitted(replacement))
          throw Error('Review the replacement keys first.');
        // Neither a receiving-key proof nor its opening belongs on a public card.
        const signature = await sign(job);
        if (!isHexString(signature, frameSlotSize(null)) || !signature.startsWith('0xff') ||
            await verify(signingHash, concat([publicKey, signature])) !== true || !await permitted(replacement))
          throw Error('Could not confirm the replacement key.');
        return signature;
      },
      async acceptGuardian(job, summary) {
        if (used || job.address !== address || job.genesis !== genesis || !job.invite ||
            job.key.role !== role || job.key.generation !== generation || !await permitted(summary))
          throw Error('Check the guardian invitation and account again.');
        used = true;
        const { publicKey, salt } = await opening(job.key);
        await checkedGuardianJob(job, opening);
        if (await approve(summary) !== true || !await permitted(summary))
          throw Error('Review the guardian role first.');
        const proof = concat([publicKey, salt, await sign(job)]);
        active();
        await verifyAcceptance(job, proof, verify);
        return proof;
      },
      async enrollment(bytes) {
        active();
        if (role !== 'approver' || generation !== 0n) throw Error('Use the approval key.');
        bytes = hexlify(bytes);
        const identity = { address, chainId, genesis, initCodeHash, pinnedRecovery: profile.recovery };
        const state = await client.readAccount(address, undefined, true);
        const key = { role, generation, rotation: state.nonce };
        const local = { rotation: key.rotation, current: await opening(key) };
        const { summary, challenge, action } = readEnrollmentChallenge(identity, state, local, bytes);
        const { approverAddress } = summary;
        let ownerKey, ownerOpening, ownerDigest;
        if (approverAddress) {
          identity.approverAddress = approverAddress;
          const external = await client.readAccount(approverAddress, state.blockHash);
          ownerKey = { role: 'owner', generation: 0n, rotation: external.rotation };
          ownerOpening = await opening(ownerKey);
          ownerDigest = enrollmentOwnerDigest(bytes, external, ownerOpening);
        }
        if (!await permitted(summary)) throw Error('Guardian permission changed');
        return Object.freeze({
          summary,
          async confirm() {
            if (used) throw Error('Guardian permission changed');
            used = true;
            if (!await permitted(summary)) throw Error('Guardian permission changed');
            if (await approve(summary) !== true) throw Error('Review the approval key first.');
            const fresh = await client.readAccount(address, undefined, true);
            const job = { enrollment: bytes, state: fresh, identity, key, index: null };
            await checkedGuardianJob(job, opening);
            const external = approverAddress && await client.readAccount(approverAddress, fresh.blockHash);
            if (external && enrollmentOwnerDigest(bytes, external, ownerOpening) !== ownerDigest)
              throw Error('The approval account changed. Review it again.');
            if (!await permitted(summary)) throw Error('Guardian permission changed');
            // Always stateless. Enrollment has no Frame reservation or journal entry.
            let signature = await sign(job);
            if (external) {
              if (!await permitted(summary)) throw Error('Guardian permission changed');
              const linked = await sign({ ...job, key: ownerKey, external });
              signature = concat([signature, ownerOpening.publicKey, ownerOpening.salt, linked]);
            }
            await verifyEnrollmentProof(identity, fresh, action, challenge, signature, verify, external);
            active();
            return signature;
          },
        });
      },
      async current(scope) {
        if (!guardianScopeFor(client, scope) || scope.role !== role ||
            scope.address !== address || scope.chainId !== chainId ||
            scope.genesis !== genesis || scope.initCodeHash !== initCodeHash ||
            !(await permitted(scope))) return false;
        if (!previews.has(scope.summary)) {
          const key = { role, generation, rotation: scope.rotation };
          guardianPosition(key);
          if (!same(await opening(key), scope.key) ||
              !matchesSuccessor(key, await opening(next(key)), scope.next, scope.plan)) return false;
          active();
          previews.set(scope.summary, { scope, key });
        }
        return true;
      },
      async approve(summary) {
        const entry = previews.get(summary);
        if (!entry || used) return false;
        used = true;
        if (!(await permitted(entry.scope)) || (await approve(summary)) !== true) return false;
        approved = entry;
        return true;
      },
      async sign(digest, size) {
        if (!approved || digest !== approved.scope.signingHash ||
            !guardianScopeFor(client, approved.scope, true)) throw Error('Guardian approval required');
        const { scope, key } = approved;
        approved = undefined;
        if (!(await permitted(scope))) throw Error('Guardian permission changed');
        const { plan, summary } = scope;
        const state = await client.readAccount(address, undefined, true, undefined, plan.action);
        recheckGuardian({ guardian: scope.guardian, action: plan.action, signingHash: digest }, state);
        const index = await indexFor(key);
        if (size !== frameSlotSize(index)) throw Error('Guardian slot changed. Review again.');
        const job = { key, state, plan, profile, address, initCodeHash, index, digest };
        const review = await checkedGuardianJob(job, opening);
        const quote = quoteFrameFunding(state, review.action.value, review.maxFee, review.tip, review.maxGas);
        if (quote.expectedFeeAsset !== summary.estimatedFeeSource || !(await permitted(scope)))
          throw Error('Guardian approval changed');
        if (index !== null) await slots.consumeGuardian(backup, key, index);
        else await slots?.observeGuardian(backup, key);
        if (!(await permitted(scope))) throw Error('Guardian permission changed');
        const signature = await sign(job);
        active();
        return signature;
      },
    });
  }

  return { guardianOpening, guardianDevice };
}
