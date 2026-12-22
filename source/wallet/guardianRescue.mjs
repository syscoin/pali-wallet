import {
  ZeroAddress,
  ZeroHash,
  concat,
  dataSlice,
  decodeBase64,
  decodeRlp,
  encodeBase64,
  encodeRlp,
  getAddress,
  hexlify,
  id,
  isHexString,
  keccak256,
  randomBytes,
  toBeHex,
} from 'ethers';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { decodeFrameTransaction, frameTransactionId } from './eip8141Frame.mjs';
import { projectNativeFrameIntent } from './nativeFrameIntent.mjs';
import { NATIVE_ACCOUNT_FACTORY, PRIVATE_SHRINCS_VERIFIER, prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianProfileFor } from './eip8141PrivateRpc.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianProposal, guardianRecoveryDetails, guardianRecoveryProfile } from './guardianRecovery.mjs';
import { recoveryOptions, recoveryProgress } from './guardianRecoveryState.mjs';

const chainId = guardianDeployment.chainId;
const limit = (1n << 64n) - 1n;
function invalid() {
  throw Error('Invalid Guardian rescue card');
}

function replacement(input, handoff) {
  const d = guardianRecoveryDetails(input);
  // A veto must name even a request that could never install valid keys.
  if (handoff?.kind === 'retire') return d;
  if (d.newRotation < 2n || (d.nextApproval !== ZeroHash && d.approvalRotation < 2n)) invalid();
  return d;
}

// Only the birth opening can rederive the original CREATE2 address. Replacing
// the installed keys must never change that address or import a deployment.
function verifiedBirth(client, info) {
  const profile = guardianProfileFor(client);
  if (
    profile.creationCodeHash !== guardianDeployment.creationCodeHash ||
    (info.chainId !== undefined && info.chainId !== chainId) ||
    (info.genesis !== undefined && info.genesis !== client.genesis)
  )
    invalid();
  const { address, initialOwner, userSalt, initCodeHash } = info;
  const birth = prepareNativeAccountDeployment(profile, userSalt, initialOwner, chainId);
  if (birth.sender !== getAddress(address) || birth.initCodeHash !== initCodeHash) invalid();
  return birth;
}

// A handoff is a public review request. Skip the block hash so an unchanged
// account remains reviewable on a later block, but bind the live deadlines.
const operations = ['vote', 'freeze', 'execute', 'approve', 'retire'];
function handoffHash(summary, kind, state) {
  const { guardian: g, recoveryState: c } = state;
  const progress = recoveryProgress(state);
  const proposal = summary.proposal ?? ZeroHash;
  const named = proposal !== ZeroHash;
  const dual = g.approvalCommitment !== ZeroHash;
  const active = proposal === c?.proposal;
  const allowed = progress && (
    (kind === 'receive' && !named && dual && (c.proposal === ZeroHash || progress.expired)) ||
    (kind === 'freeze' && !named && !g.freezeUntil && dual) ||
    (kind === 'vote' && named && !active && (c.proposal === ZeroHash || progress.expired) &&
      recoveryOptions(state, summary).available) ||
    (kind === 'retire' && active && progress.retirementOpen) ||
    (kind === 'approve' && active && progress.approvalOpen) ||
    (kind === 'execute' && active && progress.completionOpen)
  );
  if (!allowed || !state.deployed || state.validator !== ZeroAddress ||
      g.recovery !== summary.recovery || g.singleGuardian !== summary.guardian ||
      (named && (summary.epoch !== c.epoch || (summary.nextApproval !== ZeroHash) !== dual)))
    throw Error('This recovery handoff is no longer available.');
  return keccak256(encodeRlp([
    id('PG1:handoff:' + kind), toBeHex(chainId), summary.genesis, summary.sender, summary.initCodeHash,
    g.recovery, toBeHex(c.epoch), c.proposal, proposal, toBeHex(c.readyAt), toBeHex(c.expiresAt),
    state.commitment, toBeHex(state.rotation), g.approvalCommitment, toBeHex(g.approvalRotation),
    toBeHex(g.requireSpendingKey ? 1 : 0), toBeHex(g.delay), toBeHex(g.maxSingleFee),
    g.queuedHash, toBeHex(g.readyAt), toBeHex(g.freezeUntil), toBeHex(g.frozen ? 1 : 0),
  ]));
}

export function replacementState(summary, state) {
  return keccak256(concat([handoffHash({ ...summary, proposal: ZeroHash }, 'receive', state), toBeHex(state.nonce, 32)]));
}

export function checkGuardianHandoff(card, state, kind = card.handoff?.kind) {
  if (card.kind !== 'handoff' || card.handoff?.kind !== kind ||
      card.handoff.hash !== handoffHash(card.summary, kind, state))
    throw Error('Recovery changed. Request a new code.');
  return true;
}

function card(client, info, config, input, handoff) {
  const birth = verifiedBirth(client, info);
  const { initialOwner: { publicKey, salt }, userSalt, initCodeHash } = info;
  const { guardian, delay, window, recovery } = guardianRecoveryProfile({
    ...config,
    account: birth.sender,
  });
  const d = input === undefined ? undefined : replacement(input, handoff);
  const type = handoff ? 'handoff' : 'rescue';
  const summary = {
    sender: birth.sender,
    chainId,
    genesis: client.genesis,
    initCodeHash,
    guardian,
    delay,
    window,
    recovery,
    ...(handoff && !d && { proposal: ZeroHash }),
    ...(d && { proposal: guardianProposal(chainId, recovery, birth.sender, d), ...d }),
  };
  const stamp = handoff && (handoff.hash ?? handoffHash(summary, handoff.kind, handoff.state));
  const raw = encodeRlp([
    toBeHex(chainId),
    client.genesis,
    birth.sender,
    publicKey,
    salt,
    userSalt,
    initCodeHash,
    guardian,
    toBeHex(delay),
    toBeHex(window),
    ...(d
      ? [
          d.nextCommitment,
          toBeHex(d.newRotation),
          d.nextApproval,
          toBeHex(d.approvalRotation),
          toBeHex(d.epoch),
          d.salt,
        ]
      : []),
    ...(handoff ? [concat([toBeHex(operations.indexOf(handoff.kind)), stamp])] : []),
  ]);
  const signingHash = keccak256(raw);
  const scope = id(JSON.stringify(['PG1', type, String(chainId), client.genesis]));
  const packet = concat([signingHash, raw]);
  const tag = keccak256(concat([scope, packet])).slice(2);
  const part = encodeBase64(packet);
  if (part.length > 832) invalid();
  return { text: 'PG1:' + type + ':' + tag + ':1/1:' + part, summary: Object.freeze({ ...summary, signingHash }) };
}

export function encodeGuardianRescue(client, info, config, details) {
  return Object.freeze([card(client, info, config, details).text]);
}

export function encodeGuardianHandoff(client, { info, config, details }, kind, state) {
  return Object.freeze([card(client, info, config, details, { kind, state }).text]);
}

export function readRescueCard(client, text, allowHandoff) {
  if (typeof text !== 'string' || text.length > 920) invalid();
  const [, type, part] = /^PG1:(rescue|handoff):[0-9a-f]{64}:1\/1:([A-Za-z0-9+/]+={0,2})$/.exec(text) ?? [];
  if (!part || part.length > 832 || part.length % 4) invalid();
  const fields = decodeRlp(decodeBase64(part).slice(32));
  let handoff;
  if (type === 'handoff') {
    if (allowHandoff !== true || !Array.isArray(fields)) invalid();
    const tag = fields.pop();
    if (!isHexString(tag, 33)) invalid();
    const kind = operations[Number(dataSlice(tag, 0, 1))];
    if (!kind) invalid();
    handoff = Object.freeze({ kind, hash: dataSlice(tag, 1) });
  }
  if (
    !Array.isArray(fields) ||
    ![10, 16].includes(fields.length) ||
    fields.some((x) => typeof x !== 'string')
  )
    invalid();
  const [
    chain,
    genesis,
    address,
    publicKey,
    salt,
    userSalt,
    initCodeHash,
    guardian,
    delay,
    window,
    nextCommitment,
    newRotation,
    nextApproval,
    approvalRotation,
    epoch,
    nonce,
  ] = fields;
  if (chain !== toBeHex(chainId) || genesis !== client.genesis) invalid();
  const info = Object.freeze({
    address: getAddress(address),
    initialOwner: Object.freeze({ publicKey, salt }),
    userSalt,
    initCodeHash,
  });
  const config = Object.freeze({
    guardian: getAddress(guardian),
    delay: BigInt(delay),
    window: BigInt(window),
  });
  const details =
    fields.length === 16
      ? replacement({
          nextCommitment,
          newRotation: BigInt(newRotation),
          nextApproval,
          approvalRotation: BigInt(approvalRotation),
          epoch: BigInt(epoch),
          salt: nonce,
        }, handoff)
      : undefined;
  const rebuilt = card(client, info, config, details, handoff);
  if (rebuilt.text !== text) invalid();
  return Object.freeze({ kind: type, info, config, details, summary: rebuilt.summary, ...(handoff && { handoff }) });
}

// A completed recovery can remove the module. Its public birth still
// identifies the original address, but grants no recovery permissions.
export function currentGuardianCard(client, info, g) {
  if (g.recovery === ZeroAddress) {
    verifiedBirth(client, info);
    return { info };
  }
  const config = { guardian: g.singleGuardian, delay: g.recoveryDelay, window: g.recoveryWindow };
  const result = readRescueCard(client, card(client, info, config).text);
  if (result.summary.recovery !== g.recovery) invalid();
  return result;
}

// Only the deployment's VERIFY Frame opens the birth commitment. Current
// keys may have rotated, so reuse the same CREATE2 check as a scanned card.
export async function lookupGuardianCard(client, request, input) {
  const address = getAddress(input);
  const { creationCode } = guardianProfileFor(client);
  const { guardian: g } = await client.readAccount(address);
  try {
    const found = await request('eth_getTransactionBySenderAndNonce', [address, '0x0']);
    const quantity = /^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/;
    if (!isHexString(found?.blockHash, 32) || !quantity.test(found.blockNumber) ||
        !quantity.test(found.transactionIndex)) invalid();
    // The sender index can also return pending transactions. Require the
    // same mined transaction at the canonical height and position.
    const raw = await request('eth_getRawTransactionByBlockNumberAndIndex', [
      found.blockNumber, found.transactionIndex,
    ]);
    const transaction = decodeFrameTransaction(raw);
    const [, deploy, verify] = transaction.frames;
    const intent = projectNativeFrameIntent({
      transaction, account: address,
      profile: { chainId, creationCode, factory: NATIVE_ACCOUNT_FACTORY, verifier: PRIVATE_SHRINCS_VERIFIER },
    });
    if (frameTransactionId(transaction) !== found.hash || transaction.nonce !== 0n ||
        intent.kind !== 'native-frame' || deploy.mode !== 0) invalid();
    const info = {
      address, userSalt: dataSlice(deploy.data, 0, 32), initCodeHash: keccak256(dataSlice(deploy.data, 32)),
      initialOwner: { salt: dataSlice(verify.data, 0, 32), publicKey: dataSlice(verify.data, 32, 80) },
    };
    return currentGuardianCard(client, info, g);
  } catch {
    throw Error('Could not verify this account’s first transaction. Scan its recovery card instead.');
  }
}

// This path only returns public review data. A matching live policy and the
// acting wallet's own permission are established separately by the controller.
export function createGuardianRescueReader(client, current, done, allowHandoff = false) {
  let closed = false,
    checking = false;
  return {
    close() {
      closed = true;
    },
    async push(text) {
      if (closed || checking) return;
      checking = true;
      try {
        if (current() !== true) invalid();
        const result = await readRescueCard(client, text, allowHandoff);
        if (!closed && result.handoff) {
          if (current() !== true) invalid();
          checkGuardianHandoff(result, await client.readAccount(result.info.address));
        }
        if (!closed) {
          if (current() !== true) invalid();
          closed = true;
          done(result);
        }
        return { received: 1, total: 1 };
      } finally {
        closed = true;
      }
    },
  };
}

async function receivingKey(account, role, rotation, owner) {
  const key = await account.guardianOpening(role, 0n, rotation);
  const publicKey = hexlify(key.publicKey), salt = hexlify(key.salt);
  if (!BigInt(publicKey) || owner?.publicKey === publicKey || owner?.salt === salt) invalid();
  return { publicKey, salt, commitment: ownerCommitment(chainId, rotation, salt, publicKey) };
}

export async function prepareGuardianRescue(pair, account, approver = account) {
  const { state, installed, epoch } = await pair.inspect();
  if (!installed) throw Error('Guardian recovery is not installed');
  // Skip the intermediate successor consumed by an atomic spending-key approval.
  const newRotation = state.rotation + 2n;
  const approvalRotation =
    state.guardian.approvalCommitment === ZeroHash ? 0n : state.guardian.approvalRotation + 2n;
  if (newRotation >= limit || approvalRotation >= limit) invalid();
  const owner = await receivingKey(account, 'owner', newRotation);
  const nextApproval = approvalRotation
    ? (await receivingKey(approver, 'approver', approvalRotation, owner)).commitment : ZeroHash;
  const fresh = await pair.inspect();
  if (
    !fresh.installed ||
    fresh.epoch !== epoch ||
    fresh.state.rotation !== state.rotation ||
    fresh.state.guardian.approvalRotation !== state.guardian.approvalRotation ||
    fresh.state.commitment !== state.commitment ||
    fresh.state.guardian.approvalCommitment !== state.guardian.approvalCommitment
  )
    throw Error('Guardian recovery changed during preparation');
  return replacement({ nextCommitment: owner.commitment, nextApproval, newRotation, approvalRotation, epoch, salt: hexlify(randomBytes(32)) });
}

export async function receivingOwner(details, account) {
  const owner = await receivingKey(account, 'owner', details.newRotation);
  if (owner.commitment === details.nextCommitment) return owner;
}

export async function matchesGuardianRescue(details, account, approver = account, knownOwner) {
  const d = replacement(details);
  const owner = knownOwner ?? await receivingOwner(d, account);
  if (owner?.commitment !== d.nextCommitment) return false;
  if (!d.approvalRotation) return true;
  const key = await receivingKey(approver, 'approver', d.approvalRotation, owner);
  return key.commitment === d.nextApproval;
}
