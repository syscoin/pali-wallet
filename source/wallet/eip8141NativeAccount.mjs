import { FrameStateMismatch } from './frameReceiptStatus.mjs';
import {
  AbiCoder,
  Interface,
  ZeroAddress,
  ZeroHash,
  concat,
  getAddress,
  getBytes,
  getCreate2Address,
  hexlify,
  keccak256,
  sha256,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';

import {
  encodeFrameTransaction,
  frameSigningHash,
  frameTransactionId,
  maxFrameGas,
} from './eip8141Frame.mjs';
import { assertSwapWindow } from './frameSwapPolicy.mjs';
import {
  checkGuardianWindow,
  checkRecoveryDecision,
  guardianAccount,
  guardianCall,
  guardianSnapshot,
  recheckGuardian,
} from './guardianFrame.mjs';
import { guardianProposal, guardianRecoveryDetails } from './guardianRecoveryState.mjs';
import {
  encodeBatchCall,
  reviewNativeFrameBatch,
} from './nativeFrameCallRequest.mjs';
import {
  batchFrameStatus,
  projectNativeFrameIntent,
} from './nativeFrameIntent.mjs';
import { NEVM_GUARDIAN_PROFILE, NEVM_GUARDIAN_TIP } from './nevmGuardianDeployment.mjs';
import { isNevmGuardianProfile, isNevmProfile } from './nevmFrameProfile.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';

export const NATIVE_ACCOUNT_FACTORY =
  '0x4e59b44847b379578588920cA78FbF26c0B4956C';
export const PRIVATE_SHRINCS_VERIFIER =
  '0x0000000000000000000000000000000000000102';
// The supported compact depths (1–3) cost 1M native and stateless costs
// 8M. At 100 native/gas each PROOF also pays the 100-gas warm entry.
const proofGas5757 = new Map([
  [548, 10100n],
  [564, 10100n],
  [580, 10100n],
  [5777, 80100n],
]);
const nativeAccount = new Interface([
  'function rotateCommitment(bytes32 successor)',
  'function setRecoveryModule(address module)',
  'function setValidator(address module,bytes32 key)',
]);

function fixedBytes(value, length, field) {
  const bytes = getBytes(value);
  if (bytes.length !== length) throw new Error(`Invalid ${field} length`);
  return hexlify(bytes);
}

function checkOwnerOpening(chainId, owner, nonce) {
  const publicKey = fixedBytes(owner.publicKey, 48, 'SHRINCS public key');
  const salt = fixedBytes(owner.salt, 32, 'owner salt');
  if (publicKey === '0x' + '00'.repeat(48))
    throw new Error('Invalid SHRINCS public key');
  return {
    publicKey,
    salt,
    commitment: ownerCommitment(chainId, nonce, salt, publicKey),
  };
}

/**
 * The profile supplies profile-approved creation bytecode and its pinned hash. The
 * constructor installs the full owner commitment. Before deployment, a
 * payment to the predicted address is bound only by CREATE2's 160-bit output.
 */
export function prepareNativeAccountDeployment(
  profile,
  userSalt,
  owner,
  chainId = PRIVATE_FRAME_CHAIN_ID
) {
  // Network selection is local. RPC-supplied account profiles cannot choose a signing domain.
  if (
    chainId !== PRIVATE_FRAME_CHAIN_ID &&
    chainId !== 5757n &&
    !isNevmProfile(profile, chainId)
  )
    throw new Error('Unsupported native account chain');
  const creationCode = hexlify(profile.creationCode);
  if (
    creationCode === '0x' ||
    keccak256(creationCode) !==
      fixedBytes(profile.creationCodeHash, 32, 'account creation code hash')
  ) {
    throw new Error('Account creation code does not match the pinned artifact');
  }
  const salt = fixedBytes(userSalt, 32, 'deployment salt');
  const initialOwner = checkOwnerOpening(chainId, owner, 0n).commitment;
  const initCode = concat([
    creationCode,
    AbiCoder.defaultAbiCoder().encode(['bytes32'], [initialOwner]),
  ]);
  const initCodeHash = keccak256(initCode);
  return Object.freeze({
    factory: NATIVE_ACCOUNT_FACTORY,
    sender: getCreate2Address(NATIVE_ACCOUNT_FACTORY, salt, initCodeHash),
    initialOwner,
    initCodeHash,
    data: concat([salt, initCode]),
  });
}

function frame(mode, flags, target, limits, value, data, minState) {
  const { execution, state = minState } = limits;
  if (minState !== undefined && state < minState)
    throw new Error('Insufficient zkSYS Frame state gas');
  return Object.freeze({
    mode,
    flags,
    target,
    executionGas: execution,
    stateGas: state,
    value,
    data,
  });
}

// Only the proposal ID is on the wire. Store its typed preimage with the
// review so a later receipt can confirm the final keys after a restart.
function decisionDetails(action, sender, chainId) {
  if (!action.approve && action.proposal === ZeroHash && action.details == null) return null;
  const d = guardianRecoveryDetails(action.details);
  if (d.epoch !== action.epoch || guardianProposal(chainId, action.module, sender, d) !== action.proposal)
    throw new Error('Guardian decision differs from the reviewed replacement keys');
  return d;
}

function actionReview(action, sender, recovery, chainId) {
  switch (action.kind) {
    case 'batch':
      return reviewNativeFrameBatch(action.calls, sender);
    case 'execute': {
      const target = getAddress(action.target);
      // App input cannot identify the installed module. Use the verified
      // snapshot for both immediate calls and the release inside a queue.
      if (
        target === sender ||
        (recovery !== ZeroAddress && target === recovery)
      )
        throw new Error(
          'Account and recovery calls require explicit policy review.'
        );
      return Object.freeze({
        kind: action.kind,
        target,
        value: action.value,
        data: hexlify(action.data),
      });
    }
    case 'setRecoveryModule': {
      const module = getAddress(action.module);
      return Object.freeze({
        kind: action.kind,
        target: sender,
        value: 0n,
        module,
        data: nativeAccount.encodeFunctionData('setRecoveryModule', [module]),
      });
    }
    case 'setValidator': {
      const module = getAddress(action.module);
      if (module === ZeroAddress || action.key !== undefined)
        throw new Error('Invalid validator policy');
      return Object.freeze({
        kind: action.kind,
        target: sender,
        value: 0n,
        module,
        data: nativeAccount.encodeFunctionData('setValidator', [
          module,
          ZeroHash,
        ]),
      });
    }
    default:
      return Object.freeze({
        ...guardianCall(action, sender),
        target: sender,
        value: 0n,
        ...(action.kind === 'decideRecovery' && {
          details: decisionDetails(action, sender, chainId),
          ...(action.approve && { signer: action.signer }),
        }),
        ...(action.kind === 'queueProtected' && { release: action.release }),
      });
  }
}

function proofEntry(opts, chainId, tankProfile, approval, rotation, expected, dual) {
  const { limits } = opts;
  const owner = approval ? opts.approver : opts.owner;
  const nextOwner = approval ? opts.nextApprover : opts.nextOwner;
  const size = approval ? opts.approvalSignatureBytes : opts.signatureBytes;
  const limit = approval ? limits.approvalProof ?? limits.proof : limits.proof;
  if (!owner || !nextOwner) throw new Error('Missing required SHRINCS opening');
  const opening = checkOwnerOpening(chainId, owner, rotation);
  // Only a joint action may carry a peer's unopened successor. Each
  // custodian checks its own derivation again before signing the digest.
  const next = dual && chainId === 5757n && typeof nextOwner === 'string'
    ? { commitment: fixedBytes(nextOwner, 32, 'successor commitment') }
    : checkOwnerOpening(chainId, nextOwner, rotation + 1n);
  if (opening.commitment !== expected)
    throw new Error('Owner opening does not match the reviewed account state');
  const gas = proofGas5757.get(size);
  if (gas === undefined)
    throw new Error('Unsupported SHRINCS signature length');
  // On a deployed, unprotected Guardian account, the fixed transaction cost
  // may have no state charge to cover it. Keep the original profile unchanged.
  const ordinary =
    opts.state.deployed && opts.state.guardian?.approvalCommitment === ZeroHash;
  const execution = ordinary && size !== 5777 ? 30100n : gas;
  const budget = tankProfile && !limit ? { execution, state: 0n } : limit;
  if (chainId === 5757n && budget.execution < execution)
    throw new Error('Insufficient zkSYS Frame proof gas');
  const claim = concat([sha256(opening.publicKey), ZeroHash]);
  const proof = frame(3, 0, PRIVATE_SHRINCS_VERIFIER, budget, 0n, claim);
  return { approval, opening, next, size, proof };
}

function checkIndependent(keys) {
  for (const field of ['publicKey', 'salt', 'commitment']) {
    const values = keys.map((key) => key[field]).filter((v) => v !== undefined);
    if (new Set(values).size !== values.length)
      throw new Error('Rotation requires a fresh SHRINCS key and salt');
  }
}

/**
 * A delayed request binds the complete payment for the next nonce. Expose
 * only its review until it is independently prepared against live state.
 */
export function prepareNativeAccountAction(
  options,
  chainId = PRIVATE_FRAME_CHAIN_ID
) {
  return prepare(options, chainId, false);
}

// Treat the caller's action as one immutable review input. In particular, a
// getter must not change the method or a policy key between the checks and
// the encoded Frame, including inside a queued release or recovery details.
function snapshotAction(value, seen = new WeakSet()) {
  if (value instanceof Uint8Array) return hexlify(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('Cyclic native account action');
  seen.add(value);
  const copy = Array.isArray(value)
    ? value.map((item) => snapshotAction(item, seen))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotAction(item, seen)]));
  seen.delete(value);
  return Object.freeze(copy);
}

function prepare(options, chainId, preview) {
  const {
    profile,
    userSalt,
    initialOwner,
    nextOwner,
    approver,
    state,
    limits,
    approvalSignatureBytes,
  } = options;
  const { maxFee, tip } = options.fees;
  const fees = Object.freeze({ maxFee, tip });
  let action = snapshotAction(options.action);
  const { nonce, rotation, commitment, deployed } = state;
  const guardian = guardianSnapshot(state.guardian);
  const { kind } = action;
  const queue = kind === 'queueProtected';
  const decision = kind === 'decideRecovery';
  const nevmGuardian = isNevmGuardianProfile(profile, chainId);
  const approval = decision && action.approve === true;
  const protectedAccount =
    !!guardian && guardian.approvalCommitment !== ZeroHash;
  const approvalOnly = approval && action.signer === 'approver';
  const dual = protectedAccount && !queue && !approval;
  const batch = kind === 'batch';
  if (
    batch &&
    (approver ||
      protectedAccount ||
      guardian?.frozen ||
      (guardian && guardian.recovery !== ZeroAddress) ||
      (chainId === 5757n
        ? !guardian ||
          state.validator !== ZeroAddress ||
          typeof state.tankCredit !== 'bigint'
        : !isNevmProfile(profile, chainId) || nevmGuardian))
  )
    throw new Error('Frame batches require an unprotected native account');
  if (
    !guardian &&
    (!['execute', 'batch', 'setRecoveryModule', 'setValidator'].includes(
      kind
    ) ||
      approver)
  )
    throw new Error('Missing reviewed guardian state');
  const replace = kind === 'replaceFrozenGuardian';
  const restrictedManagement = queue || decision || replace;
  const restrictedTip = nevmGuardian ? NEVM_GUARDIAN_TIP : 0n;
  if (guardian?.frozen && !decision && !replace)
    throw new Error('Invalid frozen recovery authorization');
  if (replace && (
    (chainId !== 5757n && !nevmGuardian) || !dual || fees.tip !== restrictedTip ||
    guardian.recovery === ZeroAddress || getAddress(action.recovery) === guardian.recovery ||
    guardian.recoveryEpoch !== action.epoch || guardian.freezeUntil !== action.deadline ||
    guardian.queuedHash !== ZeroHash
  )) throw new Error('Invalid frozen Guardian replacement');
  if (decision) {
    if ((chainId !== 5757n && !nevmGuardian) || !deployed || fees.tip !== restrictedTip)
      throw new Error('Invalid Guardian decision');
    checkRecoveryDecision(action, state);
  }
  if (
    (protectedAccount &&
      ['setValidator', 'setRecoveryModule'].includes(kind)) ||
    (kind === 'setValidator' &&
      guardian &&
      guardian.recovery !== ZeroAddress) ||
    ((queue || kind === 'cancelProtected') && !guardian?.delay) ||
    (!deployed && protectedAccount)
  )
    throw new Error('Invalid protected action');
  if (
    protectedAccount &&
    !dual &&
    (fees.tip !== restrictedTip || fees.maxFee > guardian.maxSingleFee)
  )
    throw new Error('Protected single approval exceeds fee or tip policy');
  const deployment = prepareNativeAccountDeployment(
    profile,
    userSalt,
    initialOwner,
    chainId
  );
  const sender = deployment.sender;
  if (!deployed && (nonce !== 0n || rotation !== 0n || commitment !== null))
    throw new Error('Invalid account birth state');
  const currentOwner = deployed
    ? fixedBytes(commitment, 32, 'observed owner commitment')
    : deployment.initialOwner;
  const tankProfile = chainId === 5757n && typeof state.tankCredit === 'bigint';
  const entries = [];
  if (!approvalOnly)
    entries.push(
      proofEntry(options, chainId, tankProfile, false, rotation, currentOwner, dual)
    );
  if (dual || approvalOnly)
    entries.push(
      proofEntry(
        options,
        chainId,
        tankProfile,
        true,
        guardian.approvalRotation,
        guardian.approvalCommitment,
        dual
      )
    );
  const ownerSuccessor = approvalOnly
    ? currentOwner
    : entries[0].next.commitment;
  if (batch && entries[0].size !== 5777 &&
      !(entries[0].size === 548 && deployed && rotation > 0n))
    throw new Error('Unsupported Frame batch proof');
  const approvalSuccessor =
    dual || approvalOnly
      ? entries.at(-1).next.commitment
      : guardian?.approvalCommitment;
  const keys = entries.flatMap(({ opening, next }) => [opening, next]);
  if (kind === 'setGuardianPolicy' && action.approvalCommitment !== ZeroHash) {
    if (!action.approver) {
      if (!dual || action.approvalRotation !== guardian.approvalRotation + 1n ||
          action.approvalCommitment !== approvalSuccessor)
        throw new Error('Missing approval opening');
    } else {
      const enrollment = checkOwnerOpening(
        chainId,
        action.approver,
        action.approvalRotation
      );
      if (enrollment.commitment !== action.approvalCommitment)
        throw new Error('Approval opening does not match the policy');
      if (enrollment.commitment !== approvalSuccessor) keys.push(enrollment);
    }
  }
  if (queue) {
    // The request consumes the old key. The future review starts at its
    // successor, so also compare that old key with the approval opening.
    keys.push(checkOwnerOpening(chainId, approver, guardian.approvalRotation));
  }
  checkIndependent(keys);
  if (
    keys.some((key) => key.commitment === ZeroHash) ||
    ownerSuccessor === approvalSuccessor ||
    (protectedAccount &&
      (currentOwner === guardian.approvalCommitment ||
        ownerSuccessor === guardian.approvalCommitment ||
        approvalSuccessor === currentOwner))
  )
    throw new Error('Invalid guardian key separation');
  if (queue) {
    const release = action.release;
    if (!['execute', 'setGuardianPolicy'].includes(release?.action?.kind))
      throw new Error('A queue requires a reviewed release');
    const { review } = prepare(
      {
        ...options,
        owner: nextOwner,
        nextOwner: release.nextOwner,
        action: release.action,
        fees: release.fees,
        limits: release.limits,
        signatureBytes: release.signatureBytes,
        state: {
          ...state,
          nonce: nonce + 1n,
          rotation: rotation + 1n,
          commitment: ownerSuccessor,
        },
      },
      chainId,
      true
    );
    action = { kind, signingHash: review.signingHash, release: review };
  }
  const frames = entries.map(({ proof, size }) =>
    Object.freeze({ ...proof, proofLength: BigInt(48 + size) })
  );
  if (!deployed) {
    // The counterfactual address can have prepaid credit and no native
    // account. CREATE2 then needs the account, two slots and 45 proxy bytes.
    const birth = tankProfile
      ? ((state.balance === 0n ? 120n : 0n) + 2n * 64n + 45n) * 1530n
      : undefined;
    frames.push(
      frame(0, 0, deployment.factory, limits.deploy, 0n, deployment.data, birth)
    );
  }
  // APPROVE reserves payer and total credit writes, plus a possible distinct
  // tip recipient. The including block can select the tank even on a SYS quote.
  const tankState =
    fees.maxFee > 0n ? (fees.tip === 0n ? 2n : 3n) * 66n * 1530n : 0n;
  frames.push(
    frame(
      1,
      3,
      null,
      limits.verify,
      0n,
      concat(
        entries.flatMap(({ opening, next }) => [
          opening.salt,
          opening.publicKey,
          next.commitment,
        ])
      ),
      tankProfile ? tankState : undefined
    )
  );
  const count = BigInt(entries.length);
  if (
    limits.rotate.execution < count * 64000n ||
    limits.rotate.state < count * 100000n
  )
    throw new Error('Insufficient native account rotation gas');
  const reviewedAction = actionReview(action, sender, guardian?.recovery, chainId);
  if (kind === 'cancelProtected' && reviewedAction.queuedHash !== guardian.queuedHash)
    throw new Error('The Guardian request changed. Review it again.');
  const rotate = dual
    ? guardianAccount.encodeFunctionData('rotateBoth', [
        ownerSuccessor,
        approvalSuccessor,
      ])
    : approvalOnly
    ? guardianAccount.encodeFunctionData('rotateApproval', [approvalSuccessor])
    : nativeAccount.encodeFunctionData('rotateCommitment', [ownerSuccessor]);
  // The first SENDER persists the rollover even if the application reverts.
  frames.push(frame(2, 0, null, limits.rotate, 0n, rotate));
  const apps = batch ? reviewedAction.calls : [reviewedAction];
  if (batch) assertSwapWindow(apps, sender, state.timestamp);
  const send = { ...limits.send };
  for (const [index, request] of apps.entries()) {
    // Only the application calls share rollback. Size the real self-call
    // calldata before deriving the fee cap and signing hash.
    const flags = index + 1 < apps.length ? 4 : 0;
    const call = batch ? encodeBatchCall(apps, index) : request;
    frames.push(frame(2, flags, call.target, send, call.value, call.data));
  }
  const tx = Object.freeze({
    chainId,
    nonce,
    sender,
    frames: Object.freeze(frames),
    maxFee: fees.maxFee,
    tip: fees.tip,
  });
  const digest = frameSigningHash(tx);
  if (!preview && !decision) checkGuardianWindow(guardian, state.timestamp, kind, digest);
  const review = Object.freeze({
    chainId: tx.chainId,
    nonce,
    sender,
    factory: deployed ? null : deployment.factory,
    initialOwner: deployment.initialOwner,
    rotation,
    initCodeHash: deployment.initCodeHash,
    verifier: PRIVATE_SHRINCS_VERIFIER,
    currentOwner,
    nextOwner: ownerSuccessor,
    ...(guardian && { guardian, nextApproval: approvalSuccessor }),
    ...((dual || approvalOnly) && { approvalSignatureBytes }),
    action: reviewedAction,
    intent: projectNativeFrameIntent({
      transaction: tx,
      account: sender,
      profile: {
        chainId,
        verifier: PRIVATE_SHRINCS_VERIFIER,
        factory: NATIVE_ACCOUNT_FACTORY,
        creationCode: profile.creationCode,
        ...(nevmGuardian && { accountProfile: NEVM_GUARDIAN_PROFILE }),
      },
    }),
    ...(nevmGuardian && { accountProfile: NEVM_GUARDIAN_PROFILE }),
    ...((tankProfile || isNevmProfile(profile, chainId)) && { maxGas: maxFrameGas(tx) }),
    maxFee: tx.maxFee,
    tip: tx.tip,
    gasBudgets: Object.freeze(
      frames.map(({ mode, executionGas, stateGas }) =>
        Object.freeze({ mode, executionGas, stateGas })
      )
    ),
    signatureBytes: entries[0].size,
    signingHash: digest,
  });
  if (
    batch &&
    (review.intent.kind !== 'native-frame' ||
      review.intent.actions.length !== apps.length ||
      review.intent.actions.some(
        (projected, i) =>
          projected.to !== apps[i].target ||
          projected.data !== apps[i].data ||
          projected.value !== apps[i].value.toString()
      ))
  )
    throw new Error('Unsupported native batch intent');
  if (
    batch &&
    chainId !== 5757n &&
    review.maxGas - frames.reduce((n, f) => n + f.stateGas, 0n) > 1n << 24n
  )
    throw new Error('NEVM Frame batch exceeds the execution gas cap');
  function checkManagementFee(snapshot) {
    if (!nevmGuardian || !restrictedManagement) return;
    // The paired header sets a floor for the quote. It cannot tell us what
    // the network charges when either signer returns from review.
    const { baseFee } = snapshot;
    if (typeof baseFee !== 'bigint' || baseFee < 0n || baseFee >= 1n << 256n)
      throw new Error('Missing or invalid current NEVM base fee');
    const price = baseFee > profile.baseFee ? baseFee : profile.baseFee;
    if (review.maxFee < (price + restrictedTip) * review.maxGas)
      throw new Error('NEVM Guardian fee cap cannot pay the required tip');
  }
  checkManagementFee(state);

  function withWitnesses(witnesses) {
    return {
      ...tx,
      frames: [
        ...entries.map(({ proof }, i) => ({
          ...proof,
          data: concat([proof.data, witnesses[i]]),
        })),
        ...frames.slice(entries.length),
      ],
    };
  }
  async function checkObserved(observe) {
    const observed = await observe(sender);
    if (
      observed.nonce !== nonce ||
      observed.rotation !== rotation ||
      observed.commitment !== commitment ||
      observed.deployed !== deployed ||
      (batch && chainId === 5757n && observed.validator !== ZeroAddress)
    )
      throw new Error('Native account state changed after review');
    if (batch) assertSwapWindow(apps, sender, observed.timestamp);
    recheckGuardian(review, observed);
    checkManagementFee(observed);
  }
  // Capture only reviewed immutable bytes. A retry requires fresh review and
  // signer reservation; a signer failure may have consumed a stateful leaf.
  let used = preview;
  return {
    review,
    get encodedBytes() {
      const reserved = entries.map(({ size }) => new Uint8Array(48 + size));
      return (encodeFrameTransaction(withWitnesses(reserved)).length - 2) / 2;
    },
    async authorize({
      approve,
      observe,
      sign,
      verify,
      signApproval = undefined,
      verifyApproval = undefined,
    }) {
      if (used) throw new Error('Native frame review was already consumed');
      used = true;
      if ((await approve(review)) !== true)
        throw new Error('Native frame review was declined');
      if (
        (dual || approvalOnly) &&
        (typeof signApproval !== 'function' ||
          typeof verifyApproval !== 'function')
      )
        throw new Error('Missing approval signer');
      const witnesses = [];
      for (const { opening, approval, size } of entries) {
        await checkObserved(observe);
        const signature = fixedBytes(
          await (approval ? signApproval : sign)(digest, size),
          size,
          'SHRINCS signature'
        );
        const witness = concat([opening.publicKey, signature]);
        if (
          (await (approval ? verifyApproval : verify)(digest, witness)) !== true
        )
          throw new Error('Native frame proof failed local verification');
        witnesses.push(witness);
      }
      const signed = withWitnesses(witnesses);
      if (frameSigningHash(signed) !== digest)
        throw new Error('Native signing hash changed');
      return {
        raw: encodeFrameTransaction(signed),
        id: frameTransactionId(signed),
        digest,
      };
    },
  };
}

/**
 * A reverted application call can coexist with a successful key rollover.
 * The receipt identifies the block to read; only the observed account state
 * can establish that the wallet's approved successor is now installed.
 */
export async function confirmNativeAccountRotation(
  review,
  signed,
  receipt,
  observeAtBlock
) {
  if (
    fixedBytes(receipt.transactionHash, 32, 'receipt transaction hash') !==
      signed.id ||
    signed.digest !== review.signingHash
  ) {
    throw new Error('Receipt does not match the reviewed native transaction');
  }
  const blockHash = fixedBytes(receipt.blockHash, 32, 'receipt block hash');
  if (review.action.kind === 'batch') {
    const frames = receipt.frameReceipts;
    const count = review.action.calls.length;
    const start = review.factory === null ? 3 : 4;
    if (
      !Array.isArray(frames) ||
      frames.length !== start + count ||
      !frames.slice(0, start).every((f) => f?.status === '0x1') ||
      !['0x0', '0x1'].includes(receipt.status) ||
      batchFrameStatus(frames.slice(start).map((f) => f?.status)) !==
        receipt.status
    )
      throw new Error('Invalid native Frame batch receipt');
  }
  const state = await observeAtBlock(review.sender, blockHash);
  // CREATE2 initializes a new account's nonce to one. Payment approval then
  // increments it again in a first-spend transaction that deploys the account.
  const expectedNonce = review.nonce + (review.factory === null ? 1n : 2n);
  if (
    fixedBytes(state.blockHash, 32, 'observed block hash') !== blockHash ||
    state.deployed !== true
  ) {
    throw new Error('Cannot reconcile native transaction at the receipt block');
  }
  if (state.nonce !== expectedNonce)
    throw new FrameStateMismatch('Cannot reconcile native transaction at the receipt block');
  const commitment = fixedBytes(
    state.commitment,
    32,
    'observed owner commitment'
  );
  // Installing an ERC-1271 validator clears the SHRINCS root. A reverted
  // policy change leaves the signed rollover in place instead.
  const installedValidator =
    review.action.kind === 'setValidator' &&
    commitment === ZeroHash &&
    state.validator != null &&
    getAddress(state.validator) === review.action.module;
  const { action, guardian } = review;
  const success = receipt.status === '0x1';
  const decision = action.kind === 'decideRecovery';
  const recovered = decision && success && action.approve
    ? decisionDetails(action, review.sender, review.chainId)
    : null;
  const approvalOnly = action.signer === 'approver';
  const ownerRotation = recovered?.newRotation ?? (approvalOnly ? review.rotation : review.rotation + 1n);
  if (
    state.rotation !== ownerRotation ||
    (commitment !== (recovered?.nextCommitment ?? review.nextOwner) && !installedValidator)
  ) {
    throw new FrameStateMismatch('Native owner rotation was not confirmed');
  }
  if (guardian) {
    const g = state.guardian;
    if (success && (decision || action.kind === 'replaceFrozenGuardian')) {
      const retained = !!recovered && guardian.approvalCommitment !== ZeroHash;
      const module = decision ? (retained ? action.module : ZeroAddress) : action.recovery;
      const freezeUntil = retained
        ? (guardian.freezeUntil > state.timestamp ? state.timestamp : guardian.freezeUntil)
        : 0n;
      if (!g || g.recovery !== module || g.frozen || g.freezeUntil !== freezeUntil ||
          g.recoveryEpoch !== action.epoch + 1n || g.queuedHash !== ZeroHash || g.readyAt ||
          g.requireSpendingKey !== (module !== ZeroAddress && guardian.requireSpendingKey) ||
          g.delay !== guardian.delay || g.maxSingleFee !== guardian.maxSingleFee ||
          (retained && (g.singleGuardian !== guardian.singleGuardian ||
            g.recoveryDelay !== guardian.recoveryDelay || g.recoveryWindow !== guardian.recoveryWindow)))
        throw new FrameStateMismatch('Guardian ' + (decision ? 'decision' : 'replacement') + ' was not confirmed');
    }
    const changed = action.kind === 'setGuardianPolicy' && success;
    const approval = recovered?.nextApproval ?? (changed ? action.approvalCommitment : review.nextApproval);
    const counter = recovered?.approvalRotation ?? (changed
      ? action.approvalRotation
      : guardian.approvalRotation + (review.approvalSignatureBytes ? 1n : 0n));
    if (
      state.guardian?.approvalCommitment !== approval ||
      state.guardian?.approvalRotation !== counter
    )
      throw new FrameStateMismatch('Native approval rotation was not confirmed');
  }
  return state.rotation;
}
