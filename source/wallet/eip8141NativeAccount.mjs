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
import { projectNativeFrameIntent } from './nativeFrameIntent.mjs';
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
  if (chainId !== PRIVATE_FRAME_CHAIN_ID && chainId !== 5757n)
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

function actionReview(action, sender) {
  switch (action.kind) {
    case 'execute': {
      const target = getAddress(action.target);
      if (target === sender)
        throw new Error('Account self-calls require explicit policy review');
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
      throw new Error('Unsupported native account action');
  }
}

/**
 * Prepare a single frame action for the locally selected chain.
 * The caller provides the commitment and nonce read at the reviewed block.
 * A contract action is executed only after the opening authorizes the frame
 * and stages the successor, so every action binds the same rotation.
 */
export function prepareNativeAccountAction({
  profile,
  userSalt,
  initialOwner,
  owner,
  nextOwner,
  state,
  action,
  fees,
  limits,
  signatureBytes,
}, chainId = PRIVATE_FRAME_CHAIN_ID) {
  const { nonce, rotation, commitment, deployed } = state;
  const deployment = prepareNativeAccountDeployment(
    profile,
    userSalt,
    initialOwner,
    chainId
  );
  const sender = deployment.sender;
  const opening = checkOwnerOpening(chainId, owner, rotation);
  const next = checkOwnerOpening(chainId, nextOwner, rotation + 1n);
  if (
    (!deployed &&
      (nonce !== 0n ||
        rotation !== 0n ||
        commitment !== null ||
        opening.commitment !== deployment.initialOwner)) ||
    (deployed &&
      (commitment === null ||
        opening.commitment !==
          fixedBytes(commitment, 32, 'observed owner commitment')))
  ) {
    throw new Error('Owner opening does not match the reviewed account state');
  }
  if (
    opening.publicKey === next.publicKey ||
    opening.salt === next.salt ||
    next.commitment === ZeroHash ||
    opening.commitment === next.commitment
  ) {
    throw new Error('Rotation requires a fresh SHRINCS key and salt');
  }
  const proofGas = proofGas5757.get(signatureBytes);
  if (proofGas === undefined) {
    throw new Error('Unsupported SHRINCS signature length');
  }

  const tankProfile = chainId === 5757n && typeof state.tankCredit === 'bigint';
  const proofLimit =
    tankProfile && limits.proof === undefined
      ? { execution: proofGas, state: 0n }
      : limits.proof;
  if (chainId === 5757n && proofLimit.execution < proofGas)
    throw new Error('Insufficient zkSYS Frame proof gas');
  const claim = concat([sha256(opening.publicKey), ZeroHash]);
  const proofFrame = frame(
    3,
    0,
    PRIVATE_SHRINCS_VERIFIER,
    proofLimit,
    0n,
    claim
  );
  const proof = Object.freeze({
    ...proofFrame,
    proofLength: BigInt(48 + signatureBytes),
  });
  const frames = [proof];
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
      concat([opening.salt, opening.publicKey, next.commitment]),
      tankProfile ? tankState : undefined
    )
  );
  if (limits.rotate.execution < 64000n || limits.rotate.state < 100000n)
    throw new Error('Insufficient native account rotation gas');
  const reviewedAction = actionReview(action, sender);
  // The separate first SENDER frame commits the key change before application
  // execution, and cannot be rolled back by a subsequent action's revert.
  frames.push(
    frame(
      2,
      0,
      null,
      limits.rotate,
      0n,
      nativeAccount.encodeFunctionData('rotateCommitment', [next.commitment])
    )
  );
  frames.push(
    frame(
      2,
      0,
      reviewedAction.target,
      limits.send,
      reviewedAction.value,
      reviewedAction.data
    )
  );
  const tx = Object.freeze({
    chainId,
    nonce,
    sender,
    frames: Object.freeze(frames),
    maxFee: fees.maxFee,
    tip: fees.tip,
  });
  const digest = frameSigningHash(tx);
  const review = Object.freeze({
    chainId: tx.chainId,
    nonce,
    sender,
    factory: deployed ? null : deployment.factory,
    initialOwner: deployment.initialOwner,
    rotation,
    initCodeHash: deployment.initCodeHash,
    verifier: PRIVATE_SHRINCS_VERIFIER,
    currentOwner: opening.commitment,
    nextOwner: next.commitment,
    action: reviewedAction,
    intent: projectNativeFrameIntent({
      transaction: tx,
      account: sender,
      profile: {
        chainId,
        verifier: PRIVATE_SHRINCS_VERIFIER,
        factory: NATIVE_ACCOUNT_FACTORY,
        creationCode: profile.creationCode,
      },
    }),
    ...(tankProfile && { maxGas: maxFrameGas(tx) }),
    maxFee: tx.maxFee,
    tip: tx.tip,
    gasBudgets: Object.freeze(
      frames.map(({ mode, executionGas, stateGas }) =>
        Object.freeze({ mode, executionGas, stateGas })
      )
    ),
    signatureBytes,
    signingHash: digest,
  });

  function withWitness(witness) {
    return {
      ...tx,
      frames: [
        { ...proofFrame, data: concat([claim, witness]) },
        ...frames.slice(1),
      ],
    };
  }
  const reviewedState = Object.freeze({
    nonce,
    rotation,
    commitment,
    deployed,
  });
  // Capture only reviewed immutable bytes. A retry requires fresh review and
  // signer reservation; a signer failure may have consumed a stateful leaf.
  let used = false;
  return {
    review,
    get encodedBytes() {
      const reserved = new Uint8Array(48 + signatureBytes);
      return (encodeFrameTransaction(withWitness(reserved)).length - 2) / 2;
    },
    async authorize({ approve, observe, sign, verify }) {
      if (used) throw new Error('Native frame review was already consumed');
      used = true;
      if ((await approve(review)) !== true)
        throw new Error('Native frame review was declined');
      const observed = await observe(sender);
      if (
        observed.nonce !== reviewedState.nonce ||
        observed.rotation !== reviewedState.rotation ||
        observed.commitment !== reviewedState.commitment ||
        observed.deployed !== reviewedState.deployed
      ) {
        throw new Error('Native account state changed after review');
      }
      const signature = fixedBytes(
        await sign(digest, signatureBytes),
        signatureBytes,
        'SHRINCS signature'
      );
      const witness = concat([opening.publicKey, signature]);
      if ((await verify(digest, witness)) !== true) {
        throw new Error('Native frame proof failed local verification');
      }
      const signed = withWitness(witness);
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
  const state = await observeAtBlock(review.sender, blockHash);
  // CREATE2 initializes a new account's nonce to one. Payment approval then
  // increments it again in a first-spend transaction that deploys the account.
  const expectedNonce = review.nonce + (review.factory === null ? 1n : 2n);
  if (
    fixedBytes(state.blockHash, 32, 'observed block hash') !== blockHash ||
    state.deployed !== true ||
    state.nonce !== expectedNonce
  ) {
    throw new Error('Cannot reconcile native transaction at the receipt block');
  }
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
  if (
    state.rotation !== review.rotation + 1n ||
    (commitment !== review.nextOwner && !installedValidator)
  ) {
    throw new Error('Native owner rotation was not confirmed');
  }
  return state.rotation;
}
