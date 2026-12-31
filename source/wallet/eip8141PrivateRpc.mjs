import {
  ZeroAddress,
  ZeroHash,
  getAddress,
  getBytes,
  getCreate2Address,
  id,
  zeroPadValue,
  hexlify,
  keccak256,
  toQuantity,
} from 'ethers';

import { FrameStateMismatch, UnverifiedFrameInclusion } from './frameReceiptStatus.mjs';
import {
  NATIVE_ACCOUNT_FACTORY,
  confirmNativeAccountRotation,
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
  PRIVATE_SHRINCS_VERIFIER,
} from './eip8141NativeAccount.mjs';

import {
  decodeFrameTransaction,
  frameSigningHash,
  frameTransactionId,
} from './eip8141Frame.mjs';

import { matchesFrameReceiptFee } from './frameReceiptFee.mjs';
import { checkGuardianWindow, guardianCall, guardianSnapshot, recheckGuardian } from './guardianFrame.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { readGuardianModule } from './guardianModule.mjs';
import { readRecoveryState } from './guardianRecoveryState.mjs';
import {
  batchFrameStatus,
  projectNativeFrameIntent,
} from './nativeFrameIntent.mjs';
import { reviewNativeFrameBatch } from './nativeFrameCallRequest.mjs';
import {
  checkFrameTokenBalance,
  frameGasTankPins,
  quoteFrameFunding,
  readFramePaidAsset,
  readFrameTankCredit,
} from './nativeFrameFunding.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';

const implementation = '0x9571232F062B6661F4259779cDDB58654FD36469';
export const privateAccountImplementation = implementation;
const implementationHash =
  '0xe0181c093c88f00be399db05206c60f93acc6309a2170d1de5ca1794a8c51c17';
const factoryHash =
  '0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989';
const proxyHash =
  '0x576c641141cf760a2a9eb138f0f322b0ff8b1d0e4be7f8090071657b110e366d';
const bootloader = '0x0000000000000000000000000000000000008001';
const markerSlot =
  '0x0678b576bbd3b9af1682ceb1adf154bbfad21b773c6a087fc156df41ec0645fc';
const mainnetMarker =
  '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720';
const canonicalMarker =
  '0x9ce093d8469aca33737fb3f9d194c4e982319de91dc4f86237560fa12fd25662';

// solc 0.8.28 optimized the CREATE2 template on Server #423. Its final two
// words commit to the immutable implementation and the implementation's code.
export const privateFrameAccountProfile = Object.freeze({
  creationCode:
    '0x6071606081013803606d576060905f395f5160205160405190823b158360a01c17606d57823f1415811517606d575f908155600160801b60015569363d3d373d3d3d363d7360b01b815260609190911b600a526e5af43d82803e903d91602b57fd5bf360881b601e52602d90f35b5f80fd0000000000000000000000009571232f062b6661f4259779cddb58654fd36469e0181c093c88f00be399db05206c60f93acc6309a2170d1de5ca1794a8c51c17',
  creationCodeHash:
    '0x7e5dceaf8261197b5bd8126aabe15484c33651912ad23a608e1820b3ab8222ca',
});

function word(value, name) {
  const bytes = getBytes(value);
  if (bytes.length !== 32) throw new Error('Invalid native frame ' + name);
  return hexlify(bytes);
}

function ethQuantity(value) {
  if (
    typeof value !== 'string' ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/i.test(value)
  )
    throw new Error('Invalid native account nonce');
  return BigInt(value);
}

function feeQuantity(value) {
  if (
    typeof value !== 'string' ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value)
  )
    throw new Error('Invalid native frame fee or balance quantity');
  return BigInt(value);
}

// The private custody worker derives one private profile. A client for a
// different registered chain may share the wire API, never the custody.
let privateCustodyClients;

export function requirePrivateFrameCustodyClient(client) {
  if (!privateCustodyClients?.has(client))
    throw Error('This signer requires its paired private Frame profile.');
}

// Every state query refers to one canonical block of the paired genesis.
export function pairPrivateFrameRpc(request, expectedGenesisHash) {
  const client = Object.freeze(
    pairFrameRpc(
      request,
      expectedGenesisHash,
      PRIVATE_FRAME_CHAIN_ID,
      canonicalMarker
    )
  );
  (privateCustodyClients ??= new WeakSet()).add(client);
  return client;
}

// This entry point requires the wallet's approved 5757 deployment pins, not
// a setting or dapp-provided descriptor. No public route is enabled by it.
export function pairPinnedZksysFrameRpc(
  request,
  { expectedGenesisHash, profileMarker, gasTank }
) {
  const marker = word(profileMarker, 'profile marker');
  if (marker !== mainnetMarker)
    throw new Error('Invalid zkSYS Frame profile marker');
  return pairPrivateGuardianFrameRpc(request, {
    ...guardianDeployment,
    expectedGenesisHash,
    gasTank,
  });
}

// Guardian custody is distinct from the original 31337 signing domain.
const guardianProfiles = new WeakMap();
export function guardianProfileFor(client) {
  const profile = guardianProfiles.get(client);
  if (!profile) throw Error('Expected a paired 5757 Guardian client');
  return profile;
}

// Legacy 31337 remains on pairPrivateFrameRpc and has no Guardian custody.
// The public path accepts only the implementation packaged with Pali.
export function pairPrivateGuardianFrameRpc(request, pins) {
  const { chainId, expectedGenesisHash } = pins;
  if (chainId !== 5757n)
    throw new Error('Unsupported native account chain');
  const implementation = getCreate2Address(
    NATIVE_ACCOUNT_FACTORY,
    ZeroHash,
    word(pins.implementationInitHash, 'implementation init hash')
  );
  const implementationHash = word(
    pins.implementationHash,
    'implementation hash'
  );
  const creationCode =
    privateFrameAccountProfile.creationCode.slice(0, -128) +
    zeroPadValue(implementation, 32).slice(2) +
    implementationHash.slice(2);
  const creationCodeHash = keccak256(creationCode);
  if (
    creationCodeHash !== guardianDeployment.creationCodeHash ||
    pins.recoveryInitCode !== guardianDeployment.recoveryInitCode ||
    getAddress(pins.implementation) !== implementation ||
    hexlify(pins.creationCode) !== creationCode ||
    word(pins.creationCodeHash, 'proxy init hash') !== creationCodeHash
  )
    throw new Error('Mismatched guardian account deployment');
  const proxyHash = keccak256(
    '0x363d3d373d3d3d363d73' +
      implementation.slice(2) +
      '5af43d82803e903d91602b57fd5bf3'
  );
  const recovery = getAddress(pins.recovery ?? ZeroAddress);
  const profile = Object.freeze({
    implementation,
    implementationHash,
    proxyHash,
    creationCode,
    creationCodeHash,
    recovery,
    recoveryHash:
      recovery === ZeroAddress
        ? null
        : word(pins.recoveryHash, 'recovery module hash'),
  });
  const client = Object.freeze(
    pairFrameRpc(
      request,
      expectedGenesisHash,
      chainId,
      mainnetMarker,
      frameGasTankPins(pins.gasTank),
      profile
    )
  );
  guardianProfiles.set(client, profile);
  return client;
}

async function readGuardian(request, at, sender, deployed, pins, action, readRetiredEpoch) {
  const call = async (to, signature) =>
    word(
      await request('eth_call', [
        { to, data: id(signature).slice(0, 10) },
        at,
      ]),
      signature
    );
  const get = (name) => call(sender, name + '()');
  const flag = async (data) => {
    const value = BigInt(await data);
    if (value > 1n) throw new Error('Invalid guardian flag');
    return value === 1n;
  };
  const [module, approvalCommitment] = deployed
    ? await Promise.all([get('recoveryModule'), get('approvalCommitment')])
    : [ZeroHash, ZeroHash];
  if (BigInt(module) >> 160n) throw new Error('Invalid recovery module');
  const recovery = getAddress('0x' + module.slice(26));
  const next =
    action?.kind === 'queueProtected' ? action.release?.action : action;
  const installing =
    next?.kind === 'setGuardianPolicy' || next?.kind === 'replaceFrozenGuardian'
      ? getAddress(next.recovery)
      : next?.kind === 'setRecoveryModule'
      ? getAddress(next.module)
      : ZeroAddress;
  if (installing !== ZeroAddress && installing !== pins.recovery)
    throw new Error('Unexpected recovery module');
  // The selected replacement may differ from the installed module. Validate
  // both against the original account, even when local metadata was lost.
  const [installed, candidate, protection, timing] = await Promise.all([
    recovery !== ZeroAddress && readGuardianModule(request, at, sender, recovery),
    installing !== ZeroAddress && installing !== recovery &&
      readGuardianModule(request, at, sender, installing),
    approvalCommitment !== ZeroHash &&
      Promise.all(['approvalRotation', 'protectionDelay', 'maxSingleFee'].map(get)),
    // A successful decline or single-key recovery removes the module, but
    // the receipt still needs the epoch and cleared policy at this block.
    (recovery !== ZeroAddress || (deployed && readRetiredEpoch)) && Promise.all([
      flag(get('requiresSpendingKey')),
      flag(get('frozen')),
      get('recoveryEpoch').then(BigInt),
      get('freezeUntil').then(BigInt),
    ]),
  ]);
  if (installing !== ZeroAddress && (candidate || installed).recoveryHash !== pins.recoveryHash)
    throw new Error('Pinned recovery module is unavailable');
  if (next?.kind === 'decideRecovery' && (
    next !== action || !installed || recovery !== pins.recovery ||
    getAddress(next.module) !== recovery || installed.recoveryHash !== pins.recoveryHash
  )) throw new Error('Unexpected recovery module');
  if (next?.kind === 'replaceFrozenGuardian' &&
      (!candidate || !installed || installed.recoveryHash !== candidate.recoveryHash))
    throw new Error('Guardian replacement must preserve the installed policy');

  const state = {
    recovery,
    approvalCommitment,
    approvalRotation: 0n,
    delay: 0n,
    maxSingleFee: 0n,
    requireSpendingKey: false,
    frozen: false,
    queuedHash: ZeroHash,
    readyAt: 0n,
    freezeUntil: 0n,
  };
  if (protection) {
    [state.approvalRotation, state.delay, state.maxSingleFee] = protection.map(BigInt);
    if (state.delay) {
      const [hash, ready] = await Promise.all([
        get('queuedHash'),
        get('readyAt'),
      ]);
      state.queuedHash = hash;
      state.readyAt = BigInt(ready);
    }
  }
  if (installed) {
    state.singleGuardian = installed.guardian;
    state.recoveryDelay = installed.delay;
    state.recoveryWindow = installed.window;
  }
  if (timing)
    [state.requireSpendingKey, state.frozen, state.recoveryEpoch, state.freezeUntil] = timing;
  return guardianSnapshot(state);
}

function pairFrameRpc(
  request,
  expectedGenesisHash,
  chainId,
  profileMarker,
  gasTank = null,
  guardianPins = null
) {
  const profile = guardianPins ?? privateFrameAccountProfile;
  const genesis = word(expectedGenesisHash, 'genesis hash');
  if (genesis === ZeroHash)
    throw new Error('Invalid native frame genesis hash');

  async function accountBlock(blockHash, receiptHeight) {
    const [chain, first] = await Promise.all([
      request('eth_chainId', []),
      request('eth_getBlockByNumber', ['0x0', false]),
    ]);
    if (
      chain !== toQuantity(chainId) ||
      word(first?.hash, 'genesis hash') !== genesis
    )
      throw new Error('RPC endpoint does not match the paired private chain');
    const header =
      blockHash === undefined
        ? await request('eth_getBlockByNumber', ['latest', false])
        : await request('eth_getBlockByHash', [
            word(blockHash, 'block hash'),
            false,
          ]);
    const hash = word(header?.hash, 'block hash');
    if (blockHash !== undefined && hash !== word(blockHash, 'block hash'))
      throw new Error('Receipt block does not match the requested hash');
    const height = ethQuantity(header.number);
    if (receiptHeight !== undefined && height !== ethQuantity(receiptHeight))
      throw new Error('Receipt block height changed during account reads');
    async function canonical(state) {
      // Some clients resolve a block hash to its height internally. Recheck
      // after all reads so a reorg cannot mix policy and nonce across forks.
      const end = await request('eth_getBlockByNumber', [header.number, false]);
      if (
        word(end?.hash, 'canonical block hash') !== hash ||
        ethQuantity(end.number) !== height
      )
        throw new Error('Native frame block changed during account reads');
      return state;
    }
    return { header, hash, height, canonical };
  }

  async function readAccount(
    senderAddress,
    blockHash,
    includeNativeBalance = false,
    receiptFeeAsset = undefined,
    action = undefined,
    readRetiredEpoch = false,
    checkTransfer = false,
    receiptHeight = undefined
  ) {
    const sender = getAddress(senderAddress);
    const { header, hash, height, canonical } = await accountBlock(blockHash, receiptHeight);
    const at = { blockHash: hash, requireCanonical: true };
    const [marker, factoryCode, implCode, code, count, balance] =
      await Promise.all([
        request('eth_getStorageAt', [bootloader, markerSlot, at]),
        request('eth_getCode', [NATIVE_ACCOUNT_FACTORY, at]),
        request('eth_getCode', [
          guardianPins?.implementation ?? implementation,
          at,
        ]),
        request('eth_getCode', [sender, at]),
        request('eth_getTransactionCount', [sender, at]),
        includeNativeBalance
          ? request('eth_getBalance', [sender, at])
          : undefined,
      ]);
    if (
      word(marker, 'profile marker') !== profileMarker ||
      keccak256(factoryCode) !== factoryHash ||
      keccak256(implCode) !==
        (guardianPins?.implementationHash ?? implementationHash)
    )
      throw new Error('Pinned native frame profile is unavailable');
    const nonce = ethQuantity(count);
    if (
      code !== '0x' &&
      keccak256(code) !== (guardianPins?.proxyHash ?? proxyHash)
    )
      throw new Error('Unexpected native account bytecode');
    const deployed = code !== '0x';
    if (!deployed && nonce !== 0n)
      throw new Error('The counterfactual account address is occupied');
    const [owner, paidAsset, guardian, tankCredit] = await Promise.all([
      deployed
        ? Promise.all(
            ['0x91ee7961', '0xc5dbd5a7', '0x3a5381b5'].map((data) =>
              request('eth_call', [{ to: sender, data }, at])
            )
          )
        : null,
      deployed && receiptFeeAsset !== undefined
        ? readFramePaidAsset(request, gasTank, receiptFeeAsset, at)
        : null,
      guardianPins &&
        readGuardian(request, at, sender, deployed, guardianPins, action, readRetiredEpoch),
      includeNativeBalance && readFrameTankCredit(request, gasTank, sender, at),
      // Setup and signer state checks also read the action. Quote its
      // spendable tokens only on the funding read and its fresh observation.
      guardianPins &&
        checkTransfer &&
        checkFrameTokenBalance(request, sender, action, at),
    ]);
    const timestamp = guardian && ethQuantity(header.timestamp);
    if (guardian && (guardian.frozen !== (timestamp < guardian.freezeUntil) ||
        guardian.freezeUntil > timestamp + 604800n))
      throw new Error('Invalid Guardian freeze state');
    const recoveryState = guardian && guardian.recovery !== ZeroAddress &&
      await readRecoveryState(request, at, sender, guardian, timestamp, chainId);
    const snapshot = {
      paidAsset,
      blockHash: hash,
      height,
      deployed,
      nonce,
      ...(guardian && { guardian, timestamp }),
      ...(recoveryState && { recoveryState }),
      ...(includeNativeBalance && {
        balance: feeQuantity(balance),
        ...(header.gasLimit !== undefined && {
          blockGasLimit: ethQuantity(header.gasLimit),
        }),
        tankCredit,
        ...(gasTank && { baseFee: feeQuantity(header.baseFeePerGas) }),
      }),
    };
    if (!deployed)
      return canonical({
        ...snapshot,
        rotation: 0n,
        commitment: null,
        validator: ZeroAddress,
      });
    const [commitment, epoch, policy] = owner;
    const rotation = BigInt(word(epoch, 'owner rotation'));
    const validator = word(policy, 'validator');
    if (rotation >= 1n << 64n || !validator.startsWith('0x' + '00'.repeat(12)))
      throw new Error('Malformed native account policy');
    return canonical({
      ...snapshot,
      rotation,
      commitment: word(commitment, 'commitment'),
      validator: getAddress('0x' + validator.slice(26)),
    });
  }

  function readReceiptAccount(review, receipt, asset = undefined) {
    const retired = receipt.status === '0x1' && review.action.kind === 'decideRecovery';
    return readAccount(review.sender, receipt.blockHash, false, asset, undefined, retired, false, receipt.blockNumber);
  }

  function project(transaction, review, receipt = undefined) {
    const intent = projectNativeFrameIntent({
      transaction,
      account: review.sender,
      receipt,
      profile: {
        chainId,
        verifier: PRIVATE_SHRINCS_VERIFIER,
        factory: NATIVE_ACCOUNT_FACTORY,
        creationCode: profile.creationCode,
      },
    });
    // A single proof can be the owner or the approval key. The signed
    // rollover identifies that role independently of the saved display.
    const { action } = review;
    const call = intent.actions[0];
    if (transaction && (action.kind === 'decideRecovery' || call?.operation === 'decideRecovery')) {
      const role = action.approve ? action.signer
        : review.guardian.approvalCommitment === ZeroHash ? 'owner' : 'dual';
      if (action.kind !== 'decideRecovery' || call?.operation !== action.kind ||
          call.authorization !== role || call.data !== guardianCall(action, review.sender).data)
        throw new Error('Saved Guardian decision differs from the signed transaction');
    }
    return intent;
  }

  async function lookup(review, signed, transaction = undefined) {
    const receipt = await request('eth_getTransactionReceipt', [signed.id]);
    if (receipt === null) return null;
    if (
      receipt.type !== '0x6' ||
      word(receipt.transactionHash, 'receipt transaction ID') !== signed.id ||
      getAddress(receipt.from) !== getAddress(review.sender) ||
      !['0x0', '0x1'].includes(receipt.status)
    )
      throw new Error('Unexpected private native transaction receipt');
    const index = ethQuantity(receipt.transactionIndex);
    const header = await request('eth_getBlockByHash', [
      word(receipt.blockHash, 'receipt block hash'),
      false,
    ]);
    if (
      word(header?.hash, 'included block hash') !== receipt.blockHash ||
      ethQuantity(header.number) !== ethQuantity(receipt.blockNumber) ||
      !Array.isArray(header.transactions) ||
      index >= BigInt(header.transactions.length) ||
      word(header.transactions[Number(index)], 'included transaction ID') !==
        signed.id
    )
      throw new Error('Private frame transaction missing at its receipt index');
    const frames = receipt.frameReceipts;
    const frameCount =
      review.gasBudgets?.length ?? (review.factory === null ? 4 : 5);
    const batch = review.action.kind === 'batch';
    const appCount = batch ? review.action.calls.length : 1;
    if (
      !Array.isArray(frames) ||
      frames.length !== frameCount ||
      !frames.slice(0, -appCount).every((f) => f?.status === '0x1')
    )
      throw new Error(
        'Native frame authorization or rotation was not successful'
      );
    const action = batch
      ? batchFrameStatus(frames.slice(-appCount).map((f) => f?.status))
      : frames.at(-1)?.status;
    if (
      !['0x0', '0x1', '0x2'].includes(action) ||
      receipt.status !== (action === '0x1' ? '0x1' : '0x0')
    )
      throw new Error('Invalid native frame application status');
    if (getAddress(receipt.payer) !== getAddress(review.sender))
      throw new Error('Unexpected private native transaction payer');
    // Some historical receipts do not carry an exact fee. Never replace it
    // with gasUsed times effectiveGasPrice, which can round down.
    const fee =
      receipt.frameFeePaid == null ? null : feeQuantity(receipt.frameFeePaid);
    if (fee !== null) {
      const gas = ethQuantity(receipt.gasUsed);
      if (fee > review.maxFee)
        throw new Error('Native frame receipt exceeds the reviewed fee');
      if (!matchesFrameReceiptFee({
        paid: fee,
        gas,
        price: feeQuantity(receipt.effectiveGasPrice),
        maxFee: review.maxFee,
        maxGas: review.maxGas,
        tip: review.tip,
        baseFee: header.baseFeePerGas == null ? undefined : feeQuantity(header.baseFeePerGas),
      }))
        throw new Error('Native frame fee and effective gas price disagree');
    }
    const state = await readReceiptAccount(
      review,
      receipt,
      fee === null ? undefined : receipt.frameFeeAsset
    );
    // Display comes from the canonical signed envelope, not from persisted or
    // dapp-supplied labels. Older nodes may not retain raw receipt history.
    if (!transaction) {
      const raw =
        signed.raw ??
        (await request('eth_getRawTransactionByHash', [signed.id]).catch(
          () => null
        ));
      try {
        if (typeof raw === 'string') {
          const decoded = decodeFrameTransaction(raw);
          if (
            frameTransactionId(decoded) === signed.id &&
            frameSigningHash(decoded) === review.signingHash
          )
            transaction = decoded;
        }
      } catch {
        // Receipt verification above is independent of historical display.
      }
    }
    const intent = project(transaction, review, receipt);
    let rotation;
    try {
      rotation = await confirmNativeAccountRotation(review, signed, receipt, async () => state);
    } catch (error) {
      // The transaction and position were checked against a canonical block.
      // Its end state alone cannot establish the effect of an earlier frame.
      if (error instanceof FrameStateMismatch)
        throw new UnverifiedFrameInclusion(error, receipt, action, intent);
      throw error;
    }
    return {
      receipt,
      rotation,
      ...(state.guardian && { guardian: state.guardian }),
      ...(state.recoveryState && { recoveryState: state.recoveryState }),
      fee,
      paidAsset: state.paidAsset,
      action,
      intent,
    };
  }

  // The legacy journal stores only the owner successor. A guardian caller
  // must supply its authenticated full review to check the second role too.
  function requireGuardianReview(f, review) {
    if (
      !review?.guardian ||
      review.signingHash !== f.signingHash ||
      review.sender !== getAddress(f.sender) ||
      review.nonce !== BigInt(f.nonce) ||
      review.rotation !== BigInt(f.rotation) ||
      review.currentOwner !== f.currentOwner ||
      review.nextOwner !== f.successor ||
      review.maxFee !== BigInt(f.maxFee) ||
      (review.factory !== null) !== f.deployment ||
      review.chainId !== chainId
    )
      throw new Error('Missing matching guardian review');
  }

  async function readRetryState(tx, f, review) {
    const state = await readAccount(f.sender, undefined, false, undefined, review?.action);
    if (
      state.nonce !== tx.nonce ||
      state.rotation !== BigInt(f.rotation) ||
      state.deployed !== !f.deployment ||
      state.commitment !== (f.deployment ? null : f.currentOwner) ||
      state.validator !== ZeroAddress
    )
      throw new Error('Private frame state changed before resubmission');
    return state;
  }

  return {
    genesis,
    readAccount,
    async readNonce(sender) {
      const { hash, canonical } = await accountBlock();
      const count = await request('eth_getTransactionCount', [
        getAddress(sender),
        { blockHash: hash, requireCanonical: true },
      ]);
      return canonical(ethQuantity(count));
    },
    async checkBlock(hash, timestamp) {
      const { header, canonical } = await accountBlock(hash);
      if (ethQuantity(header.timestamp) !== timestamp)
        throw Error('Guardian block timestamp changed');
      await canonical();
    },
    async checkReplacementPool(sender, nonce, competingIds) {
      const address = getAddress(sender);
      const pending = ethQuantity(
        await request('eth_getTransactionCount', [address, 'pending'])
      );
      if (pending === nonce) return;
      if (pending > nonce) {
        for (const id of competingIds) {
          const tx = await request('eth_getTransactionByHash', [id]);
          if (
            tx &&
            tx.blockHash === null &&
            word(tx.hash, 'pooled transaction ID') === id &&
            getAddress(tx.from) === address &&
            ethQuantity(tx.nonce) === nonce
          )
            return;
        }
      }
      throw new Error(
        'The node reports a different spend at this nonce. Review again.'
      );
    },
    async lookupSaved(ref, review = undefined, raw = undefined) {
      if (ref.genesis !== genesis || !ref.frame)
        throw new Error('Receipt belongs to a different private frame profile');
      const f = ref.frame;
      if (guardianPins) {
        requireGuardianReview(f, review);
        // A sealed Guardian journal already has the exact signed envelope.
        // Recheck its ID and review before relying on it for historical intent.
        const tx = raw === undefined ? undefined : recoverSignedFrame(ref, raw, genesis, chainId);
        return lookup(review, {
          id: word(ref.id, 'transaction ID'),
          digest: f.signingHash,
        }, tx);
      }
      // Saved authorizations contain only the fields needed to verify inclusion
      // and the resulting ownership change. No signing operation is necessary.
      return lookup(
        {
          sender: getAddress(f.sender),
          nonce: BigInt(f.nonce),
          maxFee: BigInt(f.maxFee),
          rotation: BigInt(f.rotation),
          factory: f.deployment ? NATIVE_ACCOUNT_FACTORY : null,
          nextOwner: word(f.successor, 'successor commitment'),
          signingHash: word(f.signingHash, 'signing hash'),
          action: f.validator
            ? { kind: 'setValidator', module: getAddress(f.validator) }
            : { kind: 'execute' },
        },
        { id: word(ref.id, 'transaction ID'), digest: f.signingHash }
      );
    },
    /** @param {() => Promise<void>} [markPending]
     * @param {any} [review] */
    async resubmitExact(ref, raw, current, markPending, review = undefined) {
      const tx = recoverSignedFrame(ref, raw, genesis, chainId);
      const f = ref.frame;
      if (guardianPins) requireGuardianReview(f, review);
      const state = await readRetryState(tx, f, review);
      if (guardianPins) {
        project(tx, review);
        // Re-including the same queue after a reorg can shift the deadline.
        // Only these already signed bytes may use the shared part of both windows.
        const original = review.guardian;
        const cancel = review.action.kind === 'cancelProtected';
        if (review.action.kind === 'replaceFrozenGuardian') {
          const app = tx.frames.at(-1);
          if (tx.frames.length !== 5 || tx.frames[1].mode !== 3 || tx.tip !== 0n ||
              app.target !== tx.sender || app.value !== 0n ||
              app.data !== guardianCall(review.action, tx.sender).data ||
              review.action.epoch !== original.recoveryEpoch ||
              review.action.deadline !== original.freezeUntil)
            throw new Error('Saved Guardian replacement differs from the frozen account');
        }
        if (cancel) {
          const app = tx.frames.at(-1);
          const expected = guardianCall({ kind: 'cancelProtected', queuedHash: original.queuedHash });
          if (
            tx.frames.length !== 5 || tx.frames[1].mode !== 3 ||
            app.target !== tx.sender || app.value !== 0n || app.data !== expected.data ||
            (review.action.queuedHash ?? original.queuedHash) !== original.queuedHash
          ) throw new Error('Saved cancellation differs from the queued request');
        }
        if (
          original.readyAt &&
          (cancel || original.queuedHash === review.signingHash) &&
          original.readyAt !== state.guardian.readyAt
        ) {
          checkGuardianWindow(original, state.timestamp, review.action.kind, review.signingHash);
          recheckGuardian({
            ...review,
            guardian: { ...original, readyAt: state.guardian.readyAt },
          }, state);
        } else recheckGuardian(review, state);
      }
      current();
      // A reorg can restore the signing state while the old fee is now too
      // low. Allow reviewed replacement even if the pool rejects these bytes.
      if (ref.sealed && markPending) {
        await markPending();
        current();
        if (guardianPins && review.action.kind === 'decideRecovery') {
          recheckGuardian(review, await readRetryState(tx, f, review));
          current();
        }
      }
      let accepted;
      try {
        accepted = await request('eth_sendRawTransaction', [raw]);
      } catch (error) {
        // The response can be lost after admission, or a duplicate can be refused.
        // A matching pool or repository entry acknowledges only the original bytes.
        const known = await request('eth_getRawTransactionByHash', [
          ref.id,
        ]).catch(() => null);
        current();
        if (typeof known === 'string' && known.toLowerCase() === raw)
          return ref.id;
        throw error;
      }
      if (word(accepted, 'returned transaction ID') !== ref.id)
        throw new Error('RPC returned a different frame transaction ID');
      return ref.id;
    },
    async prepare(options) {
      const requestedAction = Object.freeze({ ...options.action });
      const fees = Object.freeze({ ...options.fees });
      const { sender } = prepareNativeAccountDeployment(
        profile,
        options.userSalt,
        options.initialOwner,
        chainId
      );
      const action =
        requestedAction.kind === 'batch'
          ? reviewNativeFrameBatch(requestedAction.calls, sender)
          : requestedAction;
      const readFunding = async (address, reviewedAction) => {
        const state = await readAccount(
          address,
          undefined,
          true,
          undefined,
          reviewedAction,
          false,
          true
        );
        if (state.validator !== ZeroAddress)
          throw new Error('Account uses an installed custom validator');
        return state;
      };
      const state = await readFunding(sender, action);
      const prepared = prepareNativeAccountAction(
        {
          ...options,
          action,
          fees,
          state,
          profile,
        },
        chainId
      );
      const { review: proposed } = prepared;
      const nativeValue = ['execute', 'batch'].includes(proposed.action.kind)
        ? proposed.action.value
        : 0n;
      const quote = (snapshot) => {
        if (action.kind === 'batch') {
          // zkSYS admits state and execution against separate block budgets.
          const stateGas = proposed.gasBudgets.reduce(
            (sum, f) => sum + f.stateGas,
            0n
          );
          if (
            snapshot.blockGasLimit === undefined ||
            stateGas > snapshot.blockGasLimit ||
            proposed.maxGas - stateGas > snapshot.blockGasLimit
          )
            throw new Error('zkSYS Frame batch exceeds the block gas limit');
        }
        return quoteFrameFunding(
          snapshot,
          nativeValue,
          fees.maxFee,
          fees.tip,
          prepared.review.maxGas
        );
      };
      const review = Object.freeze({ ...prepared.review, ...quote(state) });
      const observe = async (address) => {
        const latest = await readFunding(address, review.action);
        if (quote(latest).expectedFeeAsset !== review.expectedFeeAsset)
          throw new Error(
            'Frame fee source changed. Review the payment again.'
          );
        return latest;
      };
      // Both native loopback transports cap the full JSON message at 64 KiB. A send
      // request is larger than the matching raw-transaction result for this fixed id.
      const overhead = JSON.stringify({
        jsonrpc: '2.0',
        method: 'eth_sendRawTransaction',
        params: ['0x'],
        id: 1,
      }).length;
      if (overhead + 2 * prepared.encodedBytes > 65536)
        throw new Error(
          'Private frame exceeds the paired RPC message size limit'
        );
      let authorized;
      return {
        review,
        async authorize(callbacks) {
          authorized = Object.freeze(
            await prepared.authorize({
              ...callbacks,
              approve: () => callbacks.approve(review),
              observe,
            })
          );
          return authorized;
        },
        async broadcast(signed, saveSigned) {
          if (
            !authorized ||
            signed !== authorized ||
            typeof saveSigned !== 'function'
          )
            throw new Error(
              'Broadcast requires this wallet authorization and a receipt journal'
            );
          // Persist approval before sending so a timeout can be reconciled by ID.
          await saveSigned(authorized);
          const accepted = await request('eth_sendRawTransaction', [
            authorized.raw,
          ]);
          if (word(accepted, 'returned transaction ID') !== authorized.id)
            throw new Error('RPC returned a different frame transaction ID');
          return authorized.id;
        },
        lookup: (signed) => lookup(prepared.review, signed),
        confirm: (signed, receipt) =>
          confirmNativeAccountRotation(
            prepared.review,
            signed,
            receipt,
            () => readReceiptAccount(prepared.review, receipt)
          ),
      };
    },
  };
}

export function recoverSignedFrame(
  ref,
  raw,
  genesis,
  chainId = PRIVATE_FRAME_CHAIN_ID
) {
  const tx = decodeFrameTransaction(raw);
  const f = ref.frame;
  if (
    ref.genesis !== genesis ||
    !f ||
    tx.chainId !== chainId ||
    frameTransactionId(tx) !== ref.id ||
    frameSigningHash(tx) !== f.signingHash ||
    getAddress(tx.sender) !== getAddress(f.sender) ||
    tx.maxFee !== BigInt(f.maxFee) ||
    tx.nonce !== BigInt(f.nonce)
  )
    throw new Error(
      'Recovered envelope differs from the approved private frame'
    );
  return tx;
}
