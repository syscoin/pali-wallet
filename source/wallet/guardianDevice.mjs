import {
  Interface,
  ZeroHash,
  concat,
  formatUnits,
  getAddress,
  hexlify,
  isHexString,
  randomBytes,
} from 'ethers';
import { guardianProfileFor } from './eip8141PrivateRpc.mjs';
import { enrollmentChallenge, verifyEnrollmentProof } from './guardianEnrollmentProof.mjs';
import { guardianProposal, recoveryFor } from './guardianRecovery.mjs';

// Device permissions are local to a review on this paired client. A public
// plan can be transported and prepared again, a permission cannot.
const clients = new WeakMap();
export function guardianScopeFor(client, scope, signing = false) {
  const auth = clients.get(scope);
  return auth?.client === client && (!signing || auth.signing);
}

const transfer = new Interface(['function transfer(address,uint256)']);
const json = (value) =>
  JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? item.toString() : item));
const freeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};

function bytes(value, size) {
  const encoded = hexlify(value);
  if (!isHexString(encoded, size)) throw Error('Invalid public Guardian field');
  return encoded;
}

function quantity(n) {
  if (typeof n !== 'bigint' && !(typeof n === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(n)))
    throw Error('Invalid Guardian quantity');
  return BigInt(n);
}

// Never serialize caller objects. A signer record can contain private fields.
// All public inputs are copied before the first asynchronous permission check.
const opening = (key) => key && { publicKey: bytes(key.publicKey, 48), salt: bytes(key.salt, 32) };
const successor = key => typeof key === 'string' ? bytes(key, 32) : opening(key);
function payment({ fees, limits, action, nextOwner, signatureBytes }, nested = false) {
  const budgets = {};
  for (const name of ['proof', 'approvalProof', 'deploy', 'verify', 'rotate', 'send']) {
    const limit = limits[name];
    if (limit)
      budgets[name] = {
        execution: quantity(limit.execution),
        state: limit.state === undefined ? undefined : quantity(limit.state),
      };
  }
  const { kind } = action;
  let call;
  if (kind === 'execute') {
    call = {
      kind,
      target: getAddress(action.target),
      value: quantity(action.value),
      data: hexlify(action.data),
    };
  } else if (kind === 'setGuardianPolicy') {
    if (typeof action.requireSpendingKey !== 'boolean') throw Error('Invalid recovery requirement');
    call = {
      kind,
      recovery: getAddress(action.recovery),
      requireSpendingKey: action.requireSpendingKey,
      approvalCommitment: bytes(action.approvalCommitment, 32),
      approvalRotation: quantity(action.approvalRotation),
      delay: quantity(action.delay),
      maxSingleFee: quantity(action.maxSingleFee),
      approver: opening(action.approver),
    };
  } else if (!nested && kind === 'queueProtected') {
    call = { kind, release: payment(action.release, true) };
  } else if (!nested && kind === 'decideRecovery') {
    const { details: d, approve, signer } = action;
    if (typeof approve !== 'boolean' || (!approve && signer !== undefined))
      throw Error('Invalid Guardian decision');
    if (!d && (approve || action.proposal !== ZeroHash))
      throw Error('Recovery requires the full replacement proposal');
    call = {
      kind, signer,
      module: getAddress(action.module), epoch: quantity(action.epoch), opensAt: quantity(action.opensAt), approve,
      proposal: bytes(action.proposal, 32),
      details: d && {
        nextCommitment: bytes(d.nextCommitment, 32),
        newRotation: quantity(d.newRotation),
        nextApproval: bytes(d.nextApproval, 32),
        approvalRotation: quantity(d.approvalRotation),
        epoch: quantity(d.epoch),
        salt: bytes(d.salt, 32),
      },
    };
  } else if (!nested && kind === 'replaceFrozenGuardian') {
    call = {
      kind, recovery: getAddress(action.recovery),
      epoch: quantity(action.epoch), deadline: quantity(action.deadline),
    };
  } else if (!nested && kind === 'cancelProtected')
    call = { kind, queuedHash: bytes(action.queuedHash, 32) };
  else throw Error('Unknown Guardian operation');
  return {
    action: call,
    fees: { maxFee: quantity(fees.maxFee), tip: quantity(fees.tip) },
    limits: budgets,
    nextOwner: successor(nextOwner),
    signatureBytes,
  };
}

function publicPlan(input) {
  const p = typeof input === 'string' ? JSON.parse(input) : input;
  const out = {
    userSalt: bytes(p.userSalt, 32),
    initialOwner: opening(p.initialOwner),
    owner: opening(p.owner),
    approver: opening(p.approver),
    nextApprover: successor(p.nextApprover),
    approvalSignatureBytes: p.approvalSignatureBytes,
    ...payment(p),
    expectedSigningHash: p.expectedSigningHash === undefined ? undefined : bytes(p.expectedSigningHash, 32),
    queued: p.queued === true,
  };
  for (const size of [out.approvalSignatureBytes, out.signatureBytes, out.action.release?.signatureBytes])
    if (size !== undefined && !Number.isSafeInteger(size)) throw Error('Invalid witness size');
  return freeze(out);
}

function describe(review, details, token, recovery) {
  const { action: a, guardian: g } = review;
  const terms = {
    kind: a.kind,
    nonce: review.nonce,
    signingHash: review.signingHash,
    feeUnit: 'base units',
    maximumFee: review.maxFee,
    priorityFeePerGas: review.tip,
    maxGas: review.maxGas,
    estimatedFeeSource: review.expectedFeeAsset ?? 'Quoted again at release',
    reservation: review.reservation,
  };
  if (a.kind === 'execute') {
    if (recovery) return { ...terms, ...recovery.summary };
    if (a.data === '0x')
      return { ...terms, recipient: a.target, asset: 'SYS', amount: formatUnits(a.value, 18) };
    if (
      !token ||
      a.target !== getAddress(token.address) ||
      a.value !== 0n ||
      !Number.isInteger(token.decimals) ||
      token.decimals < 0 ||
      token.decimals > 80 ||
      typeof token.symbol !== 'string' ||
      !token.symbol
    )
      throw Error('Guardian requires a recognized transfer');
    const [recipient, amount] = transfer.decodeFunctionData('transfer', a.data);
    if (transfer.encodeFunctionData('transfer', [recipient, amount]) !== a.data)
      throw Error('Guardian requires an exact token transfer');
    return {
      ...terms,
      recipient,
      token: a.target,
      asset: token.symbol,
      amount: formatUnits(amount, token.decimals),
    };
  }
  if (a.kind === 'replaceFrozenGuardian')
    return {
      ...terms, protected: true, requireSpendingKey: g.requireSpendingKey,
      delay: g.delay, maxSingleFee: g.maxSingleFee,
    };
  if (a.kind === 'setGuardianPolicy') {
    const { recovery, requireSpendingKey, approvalCommitment, approvalRotation, delay, maxSingleFee } = a;
    return {
      ...terms,
      protected: approvalCommitment !== ZeroHash,
      recovery,
      requireSpendingKey,
      approvalCommitment,
      approvalRotation,
      delay,
      maxSingleFee,
    };
  }
  if (a.kind === 'decideRecovery') {
    if (details && guardianProposal(review.chainId, g.recovery, review.sender, details) !== a.proposal)
      throw Error('Recovery proposal differs from the reviewed replacements');
    return {
      ...terms, proposal: a.proposal, ...details,
      module: a.module, epoch: a.epoch, opensAt: a.opensAt, approve: a.approve,
    };
  }
  if (a.kind === 'queueProtected')
    return {
      ...terms,
      delaySeconds: g.delay,
      releaseWindowSeconds: 604800n,
      combinedFeeCap: review.maxFee + a.release.maxFee,
      release: describe(a.release, undefined, token, recovery),
    };
  return { ...terms, queuedHash: a.queuedHash };
}

/**
 * Each device supplies its own pinned client, enrollment and callbacks.
 * current(scope) must establish local permission for the exact key pair.
 */
export async function prepareGuardianDevice(client, input, device, permission, expectedApproverAddress) {
  const plan = publicPlan(input);
  const { role, address, chainId, genesis, initCodeHash, current, approve, sign, verify } = device;
  const prepared = await client.prepare(plan);
  const review = freeze(prepared.review);
  const { guardian, signingHash, action } = review;
  const recovery = recoveryFor(client, review, permission);
  if (
    (plan.expectedSigningHash && plan.expectedSigningHash !== signingHash) ||
    (plan.queued && guardian?.queuedHash !== signingHash)
  )
    throw Error('Guardian plan no longer matches this transaction');
  const dual = review.approvalSignatureBytes !== undefined && action.signer !== 'approver';
  if (
    !guardian ||
    review.sender !== getAddress(address) ||
    review.chainId !== chainId ||
    review.initCodeHash !== initCodeHash ||
    client.genesis !== genesis ||
    !['owner', 'approver'].includes(role) ||
    (!dual && role !== (action.signer ?? 'owner'))
  )
    throw Error('Guardian device is not enrolled for this account or role');

  const owner = role === 'owner';
  // A QR can carry the installed approval key's next commitment. A new
  // holder must complete enrollment before taking over this role.
  const effective = action.release ?? review;
  const change = effective.action;
  if (guardian.approvalCommitment !== ZeroHash && change.kind === 'setGuardianPolicy' &&
      change.approvalCommitment !== ZeroHash && (change.approvalCommitment !== effective.nextApproval ||
        change.approvalRotation !== guardian.approvalRotation + 1n))
    throw Error('Confirm a new approval key in protection setup.');
  const enrolling = action.kind === 'setGuardianPolicy' && guardian.approvalCommitment === ZeroHash &&
    action.approvalCommitment !== ZeroHash;
  const approverAddress = enrolling && expectedApproverAddress !== undefined
    ? getAddress(expectedApproverAddress) : undefined;
  const summary = freeze(
    JSON.parse(
      json({
        role,
        sender: review.sender,
        chainId,
        genesis,
        initCodeHash,
        guardian,
        ...(approverAddress && { approverAddress }),
        authorization: dual ? 'dual' : role,
        ...(guardian.readyAt &&
          action.kind !== 'queueProtected' && action.kind !== 'decideRecovery' && { expiresAt: guardian.readyAt + 604800n }),
        ownerSuccessor: review.nextOwner,
        approvalSuccessor: review.nextApproval,
        ...describe(review, plan.action.details, device.token, recovery),
        ...recovery?.summary,
      })
    )
  );
  const scope = freeze({
    plan,
    guardian,
    role,
    address: review.sender,
    chainId,
    genesis,
    initCodeHash,
    signingHash,
    summary,
    rotation: owner ? review.rotation : guardian.approvalRotation,
    key: owner ? plan.owner : plan.approver,
    next: owner ? plan.nextOwner : plan.nextApprover,
  });
  const auth = { client, signing: false };
  clients.set(scope, auth);
  const check = async () => {
    if ((await current(scope)) !== true) throw Error('Guardian permission is unavailable');
  };
  const release = plan.action.release;
  const releasePlan =
    release &&
    json({
      ...plan,
      owner: plan.nextOwner,
      ...release,
      expectedSigningHash: action.signingHash,
      queued: true,
    });
  if (recovery) await recovery.recheck();
  await check();
  let enrollment, recheckLink, confirmed = false, used = false;
  if (enrolling) {
    const identity = { address, genesis, initCodeHash, chainId, pinnedRecovery: guardianProfileFor(client).recovery, approverAddress };
    const state = await client.readAccount(address, undefined, true);
    if (state.nonce !== review.nonce) throw Error('Guardian account changed.');
    const external = approverAddress && await client.readAccount(approverAddress, state.blockHash);
    if (external) recheckLink = async () => {
      const fresh = await client.readAccount(approverAddress);
      if (['deployed', 'nonce', 'rotation', 'commitment', 'validator'].some(k => external[k] !== fresh[k]))
        throw Error('The approval account changed. Pair it again.');
    };
    // A pairing card is public. Require a fresh proof before the first activation.
    const challenge = hexlify(randomBytes(32));
    enrollment = Object.freeze({
      bytes: enrollmentChallenge(identity, state, plan.action, challenge),
      async confirm(signature) {
        await check();
        await verifyEnrollmentProof(identity, state, plan.action, challenge, signature, verify, external);
        if (recheckLink) await recheckLink();
        await check();
        confirmed = true;
      },
    });
  }
  return {
    enrollment, review,
    summary,
    plan: json({ ...plan, expectedSigningHash: signingHash }),
    releasePlan,
    async authorize(grant) {
      if (enrollment && !confirmed) throw Error('Confirm the approval key before turning on protection.');
      if (used) throw Error('Guardian review was already consumed');
      used = true;
      let ownerSignature;
      if (dual && !owner) {
        if (!grant) throw Error('Missing owner grant');
        ownerSignature = bytes(grant.signature, review.signatureBytes);
        const witness = concat([plan.owner.publicKey, ownerSignature]);
        if (
          grant?.signingHash !== signingHash ||
          grant?.genesis !== genesis ||
          (await verify(signingHash, witness)) !== true
        )
          throw Error('Invalid owner grant');
      } else if (grant !== undefined) throw Error('Unexpected owner grant');
      await check();
      if ((await approve(summary)) !== true) throw Error('Guardian review declined');
      await check();
      const localSign = async (digest, size) => {
        if (digest !== signingHash) throw Error('Guardian digest changed');
        if (recovery) await recovery.recheck();
        if (recheckLink) await recheckLink();
        await check();
        auth.signing = true;
        try {
          return bytes(await sign(digest, size), size);
        } finally {
          auth.signing = false;
        }
      };
      if (dual && owner) {
        // No second signer on this device. Rebuild from a new canonical read
        // after approval before releasing a partial witness to the companion.
        const fresh = await client.prepare(plan);
        if (json(fresh.review) !== json(review)) throw Error('Guardian review changed');
        const signature = await localSign(signingHash, review.signatureBytes);
        if ((await verify(signingHash, concat([plan.owner.publicKey, signature]))) !== true)
          throw Error('Invalid local owner proof');
        await check();
        return Object.freeze({ genesis, signingHash, signature });
      }
      const signed = await prepared.authorize({
        approve: () => true,
        sign: owner ? localSign : () => ownerSignature,
        verify,
        signApproval: owner ? undefined : localSign,
        verifyApproval: verify,
      });
      await check();
      return signed;
    },
    lookup: prepared.lookup,
    confirm: prepared.confirm,
    async broadcast(signed, saveSigned) {
      await check();
      return prepared.broadcast(signed, async (record) => {
        await saveSigned(record);
        if (recovery) await recovery.recheck();
        await check();
      });
    },
  };
}
