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

const chainId = guardianDeployment.chainId;
const limit = (1n << 64n) - 1n;
function invalid() {
  throw Error('Invalid Guardian rescue card');
}

function replacement(input) {
  const d = guardianRecoveryDetails(input);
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

function card(client, info, config, input) {
  const birth = verifiedBirth(client, info);
  const { initialOwner: { publicKey, salt }, userSalt, initCodeHash } = info;
  const { guardian, delay, window, recovery } = guardianRecoveryProfile({
    ...config,
    account: birth.sender,
  });
  const d = input === undefined ? undefined : replacement(input);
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
  ]);
  const signingHash = keccak256(raw);
  const scope = id(JSON.stringify(['PG1', 'rescue', String(chainId), client.genesis]));
  const packet = concat([signingHash, raw]);
  const tag = keccak256(concat([scope, packet])).slice(2);
  const part = encodeBase64(packet);
  if (part.length > 832) invalid();
  const summary = Object.freeze({
    sender: birth.sender,
    chainId,
    genesis: client.genesis,
    initCodeHash,
    signingHash,
    guardian,
    delay,
    window,
    recovery,
    ...(d && { proposal: guardianProposal(chainId, recovery, birth.sender, d), ...d }),
  });
  return { text: 'PG1:rescue:' + tag + ':1/1:' + part, summary };
}

export function encodeGuardianRescue(client, info, config, details) {
  return Object.freeze([card(client, info, config, details).text]);
}

function decode(client, text) {
  if (typeof text !== 'string' || text.length > 920) invalid();
  const part = /^PG1:rescue:[0-9a-f]{64}:1\/1:([A-Za-z0-9+/]+={0,2})$/.exec(text)?.[1];
  if (!part || part.length > 832 || part.length % 4) invalid();
  const fields = decodeRlp(decodeBase64(part).slice(32));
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
        })
      : undefined;
  const rebuilt = card(client, info, config, details);
  if (rebuilt.text !== text) invalid();
  return Object.freeze({ kind: 'rescue', info, config, details, summary: rebuilt.summary });
}

// A completed recovery can remove the module. Its public birth still
// identifies the original address, but grants no recovery permissions.
export function currentGuardianCard(client, info, g) {
  if (g.recovery === ZeroAddress) {
    verifiedBirth(client, info);
    return { info };
  }
  const config = { guardian: g.singleGuardian, delay: g.recoveryDelay, window: g.recoveryWindow };
  const result = decode(client, card(client, info, config).text);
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
export function createGuardianRescueReader(client, current, done) {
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
        const result = await decode(client, text);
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

async function commitments(account, newRotation, approvalRotation) {
  let first;
  const key = async (role, rotation) => {
    const opening = await account.guardianOpening(role, 0n, rotation);
    const publicKey = hexlify(opening.publicKey);
    const salt = hexlify(opening.salt);
    if (BigInt(publicKey) === 0n || first?.publicKey === publicKey || first?.salt === salt) invalid();
    first = { publicKey, salt };
    return ownerCommitment(chainId, rotation, salt, publicKey);
  };
  return {
    nextCommitment: await key('owner', newRotation),
    nextApproval: approvalRotation ? await key('approver', approvalRotation) : ZeroHash,
  };
}

export async function prepareGuardianRescue(pair, account) {
  const { state, installed, epoch } = await pair.inspect();
  if (!installed) throw Error('Guardian recovery is not installed');
  // A survivor can rotate once when consenting before execution.
  const newRotation = state.rotation + 2n;
  const approvalRotation =
    state.guardian.approvalCommitment === ZeroHash ? 0n : state.guardian.approvalRotation + 2n;
  if (newRotation >= limit || approvalRotation >= limit) invalid();
  const keys = await commitments(account, newRotation, approvalRotation);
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
  return replacement({ ...keys, newRotation, approvalRotation, epoch, salt: hexlify(randomBytes(32)) });
}

export async function matchesGuardianRescue(details, account) {
  const d = replacement(details);
  const keys = await commitments(account, d.newRotation, d.approvalRotation);
  return keys.nextCommitment === d.nextCommitment && keys.nextApproval === d.nextApproval;
}
