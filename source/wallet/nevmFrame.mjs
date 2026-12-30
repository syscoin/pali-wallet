import {
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  id,
  keccak256,
  toQuantity,
} from 'ethers';

import { nevmNativeSymbol, nevmPaymentRecipient } from '../shared/nevmPayment.ts';

import {
  NATIVE_ACCOUNT_FACTORY,
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from './eip8141NativeAccount.mjs';
import {
  MAX_FRAME_BATCH_CALLS,
  normalizeNativeFrameCall,
  reviewNativeFrameBatch,
} from './nativeFrameCallRequest.mjs';
import { parseBridgeRequest } from './nevmFrameBridge.mjs';
import { loadNevmProfile, quantity, word } from './nevmFrameProfile.mjs';

const factoryHash =
  '0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989';
const implementationSlot =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

function opening(key) {
  return Object.freeze({
    publicKey: hexlify(key.publicKey),
    salt: hexlify(key.salt),
  });
}

function identity(options) {
  return Object.freeze({
    initialOwner: opening(options.initialOwner),
    userSalt: hexlify(options.userSalt),
  });
}

function limits(kind, signatureBytes) {
  return {
    deploy: { execution: 64000n, state: 300000n },
    proof: { execution: signatureBytes === 5777 ? 80100n : 10100n, state: 0n },
    verify: { execution: 65536n, state: 0n },
    rotate: { execution: 64000n, state: 100000n },
    send:
      kind === 'relay' || kind === 'execute' || kind === 'batch'
        ? { execution: 2000000n, state: 1000000n }
        : { execution: 300000n, state: 400000n },
  };
}

function insufficientFunds(state) {
  return `Not enough ${nevmNativeSymbol(state.chainId)} for this amount and maximum fee.`;
}

// A verified but unfunded address is needed to fund the first payment.
// Keep this distinct from RPC failures, which cannot supply a wallet view.
export class NevmPaymentUnavailable extends Error {
  constructor(state, shortfall = 0n) {
    super(shortfall ? insufficientFunds(state) : 'NEVM transaction pending');
    this.sender = state.sender;
    this.balance = state.balance;
    this.shortfall = shortfall;
  }
}

function fundingError(state, action, { maxFee, tip, maxGas }) {
  if (
    action.kind === 'batch' &&
    (state.blockGasLimit === undefined ||
      state.blockGasLimit >= 1n << 64n ||
      maxGas > state.blockGasLimit)
  )
    return new Error('NEVM Frame batch exceeds the block gas limit');
  if (
    typeof maxFee !== 'bigint' ||
    typeof tip !== 'bigint' ||
    maxFee <= 0n ||
    tip < 0n ||
    maxFee >= 1n << 256n ||
    maxFee < state.baseFee * maxGas ||
    tip * maxGas > maxFee
  )
    return new Error('Invalid NEVM Frame fee cap');
  if (state.balance < action.value + maxFee) {
    if (action.kind === 'payment')
      return new NevmPaymentUnavailable(
        state,
        action.value + maxFee - state.balance
      );
    return new Error(insufficientFunds(state));
  }
  if (action.kind === 'payment' && (state.baseFee + tip) * maxGas > maxFee)
    return new Error('NEVM fees changed. Review the payment again.');
}

function checkFunding(state, action, review) {
  const error = fundingError(state, action, review);
  if (error) throw error;
  const priced = (state.baseFee + review.tip) * review.maxGas;
  return priced > review.maxFee ? review.maxFee : priced;
}

async function checkCode(request, at, address, hash) {
  const code = await request('eth_getCode', [address, at]);
  if (code === '0x' || keccak256(code) !== word(hash))
    throw new Error('Unexpected NEVM contract code');
}

// A UUPS proxy keeps the same bytecode when upgraded. Pin the executed
// implementation as well, and fail closed if the proxy loses its target.
async function checkContract(request, at, address, hash, implementationHash) {
  const [, slot] = await Promise.all([
    checkCode(request, at, address, hash),
    request('eth_getStorageAt', [address, implementationSlot, at]),
  ]);
  const implementation = word(slot);
  if (
    !implementation.startsWith('0x' + '00'.repeat(12)) ||
    implementation === ZeroHash
  )
    throw new Error('Invalid NEVM proxy implementation');
  await checkCode(
    request,
    at,
    getAddress('0x' + implementation.slice(26)),
    implementationHash
  );
}

async function view(request, at, to, signature) {
  return word(
    await request('eth_call', [{ to, data: id(signature).slice(0, 10) }, at])
  );
}

async function checkBridge(request, at, pins) {
  const { vault, relay } = pins;
  const [active, paused, guid, trustedRelay, manager] = await Promise.all([
    view(request, at, vault, 'frameDepositsOnly()'),
    view(request, at, vault, 'paused()'),
    view(request, at, vault, 'SYSAssetGuid()'),
    view(request, at, vault, 'trustedRelayerContract()'),
    view(request, at, relay, 'syscoinVaultManager()'),
    checkContract(
      request,
      at,
      vault,
      pins.vaultCodeHash,
      pins.vaultImplementationHash
    ),
    checkContract(
      request,
      at,
      relay,
      pins.relayCodeHash,
      pins.relayImplementationHash
    ),
  ]);
  if (
    BigInt(active) !== 1n ||
    paused !== ZeroHash ||
    BigInt(guid) !== 123456n ||
    BigInt(trustedRelay) !== BigInt(relay) ||
    BigInt(manager) !== BigInt(vault)
  )
    throw new Error('The NEVM Frame bridge is unavailable');
}

async function readState(request, profile, sender, at) {
  const [code, count, balance] = await Promise.all([
    request('eth_getCode', [sender, at]),
    request('eth_getTransactionCount', [sender, at]),
    request('eth_getBalance', [sender, at]),
  ]);
  const nonce = quantity(count);
  const state = {
    chainId: profile.chainId,
    sender,
    balance: quantity(balance),
    baseFee: profile.baseFee,
    blockGasLimit: profile.blockGasLimit,
    nonce,
    deployed: code !== '0x',
  };
  if (!state.deployed) {
    if (nonce !== 0n) throw new Error('The NEVM account address is occupied');
    return Object.freeze({ ...state, rotation: 0n, commitment: null });
  }
  if (keccak256(code) !== profile.proxyHash)
    throw new Error('Unexpected NEVM account code');
  const [commitment, epoch, validator, recovery, approval] = await Promise.all(
    [
      'ownerCommitment()',
      'ownerRotation()',
      'validator()',
      'recoveryModule()',
      'approvalCommitment()',
    ].map((signature) => view(request, at, sender, signature))
  );
  const rotation = BigInt(epoch);
  // This profile supports only a single native owner. Never bypass
  // an installed secondary policy or adapt it into an ordinary single sign.
  if (
    commitment === ZeroHash ||
    rotation >= (1n << 64n) - 1n ||
    nonce >= (1n << 64n) - 1n ||
    nonce <= rotation ||
    validator !== ZeroHash ||
    recovery !== ZeroHash ||
    approval !== ZeroHash
  )
    throw new Error('Unsupported NEVM account state');
  return Object.freeze({ ...state, rotation, commitment });
}

// The site and wallet entry points select different parsers. No request field
// can turn a Bridge command into an unrestricted transfer.
export function pairNevmWalletRpc(request, config) {
  return pairOwner(request, Object.freeze({ ...config }), null);
}

// Keep the site envelope separate from strict wallet-only SYS payments and
// the origin-bound, pinned native bridge commands.
export function pairNevmSiteRpc(request, config) {
  return pairOwner(request, Object.freeze({ ...config }), null, true);
}

export async function pairNevmFrameRpc(request, config) {
  const pins = Object.freeze({ ...config });
  const vault = getAddress(pins.vault);
  const relay = getAddress(pins.relay);
  if (vault === relay || vault === ZeroAddress || relay === ZeroAddress)
    throw new Error('Invalid NEVM bridge deployment');
  return pairOwner(request, pins, { vault, relay });
}

function nativePayment(payment) {
  const { recipient, value } = payment ?? {};
  const target = nevmPaymentRecipient(recipient);
  if (
    Object.keys(payment ?? {}).length !== 2 ||
    !target ||
    typeof value !== 'bigint' ||
    value <= 0n ||
    value >= 1n << 256n
  )
    throw new Error('Invalid NEVM SYS payment');
  return Object.freeze({
    kind: 'payment',
    target,
    value,
    data: '0x',
  });
}

async function pairOwner(request, pins, bridge, site = false) {
  const paired = await loadNevmProfile(request, pins);
  const pending = new Map();

  function locate(profile, { initialOwner, userSalt }) {
    const { chainId, genesisHash, blockHash } = profile;
    const { sender } = prepareNativeAccountDeployment(
      profile,
      userSalt,
      initialOwner,
      chainId
    );
    const at = Object.freeze({ blockHash, requireCanonical: true });
    const account = Object.freeze({
      chainId: toQuantity(chainId),
      genesisHash,
      sender,
      ...bridge,
    });
    return { account, at };
  }

  async function snapshot(keys) {
    const profile = await loadNevmProfile(request, pins);
    const { account, at } = locate(profile, keys);
    const [state, pendingCount] = await Promise.all([
      readState(request, profile, account.sender, at),
      bridge
        ? null
        : request('eth_getTransactionCount', [account.sender, 'pending']),
      checkCode(request, at, NATIVE_ACCOUNT_FACTORY, factoryHash),
      checkCode(
        request,
        at,
        profile.implementation,
        profile.implementationHash
      ),
      bridge && checkBridge(request, at, pins),
    ]);
    const block = await request('eth_getBlockByNumber', [
      profile.number,
      false,
    ]);
    if (
      block?.number !== profile.number ||
      word(block.hash) !== profile.blockHash
    )
      throw new Error('NEVM Frame snapshot changed');
    // Pending is only a reason to wait. Sign against canonical state, never
    // against a guessed owner rotation or the pool's next nonce.
    if (!bridge && quantity(pendingCount) !== state.nonce)
      throw new NevmPaymentUnavailable(state);
    return {
      profile,
      account,
      state:
        block.timestamp === undefined
          ? state
          : Object.freeze({ ...state, timestamp: quantity(block.timestamp) }),
    };
  }

  async function finalizedOwner(sender, blockHash) {
    const at = { blockHash, requireCanonical: true };
    const [state] = await Promise.all([
      readState(request, paired, sender, at),
      checkCode(request, at, NATIVE_ACCOUNT_FACTORY, factoryHash),
      checkCode(request, at, paired.implementation, paired.implementationHash),
    ]);
    return state;
  }

  // A locally nominated successor must also be the deployed owner at finality.
  // Keep NEVM's header, code and nonce checks independent of the zkSYS RPC.
  async function confirmed({ profile, state }) {
    if (!state.deployed || state.rotation === 0n) return false;
    const [header, pendingCount] = await Promise.all([
      request('eth_getBlockByNumber', ['finalized', false]),
      bridge ? request('eth_getTransactionCount', [state.sender, 'pending']) : null,
    ]);
    if (!header || quantity(header.number) > quantity(profile.number) ||
        (bridge && quantity(pendingCount) !== state.nonce)) return false;
    const hash = word(header.hash);
    if (BigInt(hash) === 0n) return false;
    const stable = await finalizedOwner(state.sender, hash);
    const again = await request('eth_getBlockByNumber', [header.number, false]);
    return again?.number === header.number && word(again.hash) === hash &&
      stable.deployed && stable.rotation === state.rotation &&
      stable.nonce === state.nonce && stable.commitment === state.commitment;
  }

  /**
   * @param {boolean | (() => Promise<0 | null>)} [preferCompact] Batch quotes require a local slot lookup.
   * @param {{ maxFee: bigint, signatureBytes: number, signingHash: string }} [previous] Wallet journal entry for this nonce.
   */
  async function prepare(options, preferCompact = false, previous = undefined) {
    const accountKeys = identity(options);
    const owner = opening(options.owner);
    const nextOwner = opening(options.nextOwner);
    const requestedBytes = options.signatureBytes ?? 5777;
    const transaction = bridge && Object.freeze({ ...options.transaction });
    const payment = bridge || site ? null : nativePayment(options.payment);
    const batch = 'calls' in options;
    if (
      batch &&
      (!site ||
        'call' in options ||
        'payment' in options ||
        'gasPrice' in options)
    )
      throw new Error('Unsupported NEVM batch request');
    const siteCall =
      site && !batch ? Object.freeze({ ...options.call }) : undefined;
    let siteBatch;
    if (batch) {
      const { calls } = options;
      if (!Array.isArray(calls) || calls.length > MAX_FRAME_BATCH_CALLS)
        throw new Error('Invalid NEVM batch size');
      const { sender } = locate(paired, accountKeys).account;
      siteBatch = reviewNativeFrameBatch(
        calls.map((call) => normalizeNativeFrameCall(call, sender)),
        sender
      );
    }
    const price = site ? options.gasPrice : undefined;
    if (
      requestedBytes !== 5777 ||
      (!bridge && ('transaction' in options || 'fees' in options))
    )
      throw new Error('Unsupported NEVM wallet request');
    const fees = bridge && options.fees ? { ...options.fees } : undefined;
    const snap = await snapshot(accountKeys);
    const { profile, account, state } = snap;
    // Only the authenticated wallet can ask for a compact quote. Once
    // reviewed, a different gas budget requires a new confirmation.
    // A site-supplied price binds the current quote. Only wallet-priced
    // calls can try the previous cap before constructing a replacement.
    const prior = price === undefined && !fees ? previous : undefined;
    const wantsCompact = prior
      ? prior.signatureBytes === 548
      : batch
      ? typeof preferCompact === 'function' && (await preferCompact()) === 0
      : preferCompact === true;
    const compact = (!site || batch) && wantsCompact && await confirmed(snap).catch(() => false);
    const action = site
      ? siteBatch ??
        Object.freeze(normalizeNativeFrameCall(siteCall, account.sender))
      : payment ?? parseBridgeRequest(transaction, account);
    const build = (prices, signatureBytes) =>
      prepareNativeAccountAction(
        {
          profile,
          ...accountKeys,
          owner,
          nextOwner,
          signatureBytes,
          state,
          fees: prices,
          limits: limits(action.kind, signatureBytes),
          action:
            action.kind === 'batch'
              ? action
              : {
                  kind: 'execute',
                  target: action.target,
                  data: action.data,
                  value: action.value,
                },
        },
        profile.chainId
      );

    // Fee is an aggregate wei cap. The signed tip is per gas. Neither field
    // changes the reserved witness length or gas budget.
    // BridgeHub quotes its L1 charge at a specific effective gas price.
    // Bound any site-supplied quote to the normal wallet tip, then require
    // that price on each fresh observation. Keep the tip within the quoted
    // per-gas budget, including when the complete quote is below 1 gwei.
    const normalTip = 1000000000n;
    if (price !== undefined && (typeof price !== 'bigint' || price <= 0n ||
        price < state.baseFee || price > state.baseFee + normalTip))
      throw new Error('Request a fresh NEVM gas quote.');
    const tip = price !== undefined && price < normalTip ? price : normalTip;
    // Try the authenticated envelope's cap before quoting a replacement. A
    // new base fee alone must not change the approved signing hash.
    const original = prior && prior.signatureBytes === (compact ? 548 : 5777)
      ? build({ tip, maxFee: prior.maxFee }, prior.signatureBytes)
      : null;
    const reuse = original && original.review.signingHash === prior.signingHash &&
      !fundingError(state, action, original.review);
    // Only the exact signed retry can reuse a consumed compact slot.
    const newSize = !prior && compact ? 548 : 5777;
    const prepared = reuse ? original : build(
      fees ?? {
        tip,
        maxFee:
          (price ?? (2n * state.baseFee + tip)) * build({ tip, maxFee: 0n }, newSize).review.maxGas,
      },
      newSize
    );
    if (
      prepared.encodedBytes > 128 * 1024 ||
      prepared.review.intent.kind !== 'native-frame'
    )
      throw new Error('Unsupported NEVM Frame');
    const reservation = checkFunding(state, action, prepared.review);
    if (price !== undefined && reservation !== price * prepared.review.maxGas)
      throw new Error('Review the updated NEVM gas quote.');
    const review = Object.freeze({
      ...prepared.review,
      genesisHash: profile.genesisHash,
      action,
      reservation,
      expectedFeeAsset: 'SYS',
      balance: state.balance,
      feeCap: prepared.review.maxFee,
    });

    async function observe() {
      const freshSnapshot = await snapshot(accountKeys);
      if (review.signatureBytes === 548 && !(await confirmed(freshSnapshot)))
        throw new Error('NEVM Frame owner finality changed. Review again.');
      const current = freshSnapshot.state;
      const fresh = checkFunding(current, action, review);
      if (price !== undefined && fresh !== reservation)
        throw new Error('The NEVM gas quote changed.');
      return current;
    }
    return Object.freeze({
      review,
      async authorize({ approve, sign, verify }) {
        const signed = Object.freeze(
          await prepared.authorize({
            approve: () => approve(review),
            observe,
            sign,
            verify,
          })
        );
        pending.set(signed.raw, { signed, observe, state });
        return signed;
      },
    });
  }

  return Object.freeze({
    account: async (keys) => (await snapshot(identity(keys))).account,
    // Only choose the HD key here. prepare() checks a fresh canonical snapshot,
    // including the Bridge and fee policy, after the key has been derived.
    async pairedOwner(keys) {
      const { account, at } = locate(paired, identity(keys));
      const { rotation, nonce } = await readState(request, paired, account.sender, at);
      return { account, rotation, nonce };
    },
    // A receive confirmation must also match the owner at finality. It may
    // not advertise an address based on an unfinalized owner rotation.
    finalizedOwner,
    // A public account reply only includes the sender. Build ERC-6492
    // calldata locally from the same admitted profile when needed.
    deployment(keys) {
      const { initialOwner, userSalt } = identity(keys);
      return prepareNativeAccountDeployment(paired, userSalt, initialOwner, paired.chainId);
    },
    async state(keys) {
      const { account, state } = await snapshot(identity(keys));
      return Object.freeze({ ...state, account });
    },
    prepare,
    async broadcast(raw) {
      const authorization = pending.get(raw);
      if (!authorization)
        throw new Error('NEVM broadcast requires this wallet authorization');
      // A second call during the asynchronous state read cannot claim the
      // same authorization. An uncertain submission is reconciled by its ID.
      pending.delete(raw);
      const { signed, observe, state } = authorization;
      const current = await observe();
      if (
        current.nonce !== state.nonce ||
        current.rotation !== state.rotation ||
        current.commitment !== state.commitment ||
        current.deployed !== state.deployed
      )
        throw new Error('The NEVM account changed before broadcast');
      const result = await request('eth_sendRawTransaction', [raw]);
      if (word(result) !== signed.id)
        throw new Error('Unexpected NEVM Frame transaction ID');
      return signed.id;
    },
  });
}
