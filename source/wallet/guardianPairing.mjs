import {
  ZeroAddress,
  ZeroHash,
  decodeRlp,
  encodeRlp,
  getAddress,
  hexlify,
  isHexString,
  keccak256,
  toBeHex,
} from 'ethers';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';

function opening(key) {
  const { publicKey, salt } = key;
  if (
    Object.keys(key).some((name) => !['publicKey', 'salt', 'nextSignatureBytes'].includes(name)) ||
    !isHexString(publicKey, 48) ||
    !isHexString(salt, 32)
  )
    throw Error('Expected a public Guardian opening');
  return [publicKey, salt];
}

function identity({ address, genesis, initCodeHash, chainId }) {
  if (
    ![5757n, 31337n].includes(chainId) ||
    !isHexString(genesis, 32) ||
    genesis === ZeroHash ||
    !isHexString(initCodeHash, 32) ||
    initCodeHash === ZeroHash ||
    getAddress(address) === ZeroAddress
  )
    throw Error('Invalid Guardian identity');
  return [toBeHex(chainId), genesis, address, initCodeHash];
}

// A recovery contact publishes only its own address. This is not a
// spending key, a proof of control or a vote.
export function contactBytes(device) {
  return encodeRlp(identity(device));
}

export function readContact(device, bytes, digest) {
  const raw = hexlify(bytes);
  const [chain, genesis, from, initCodeHash] = decodeRlp(raw);
  const address = getAddress(from),
    chainId = BigInt(chain),
    signingHash = keccak256(raw);
  const value = { chainId, genesis, address, initCodeHash };
  if (
    chainId !== device.chainId ||
    genesis !== device.genesis ||
    (digest
      ? digest !== signingHash || address === getAddress(device.address)
      : address !== getAddress(device.address)) ||
    contactBytes(value) !== raw
  )
    throw Error('Invalid recovery contact');
  return {
    kind: 'contact',
    summary: { sender: address, role: 'guardian', signingHash, chainId, genesis, initCodeHash },
    value,
  };
}

// A first invitation can introduce the owner's address to the companion.
// The wallet must present this identity for confirmation before enrollment.
export function pairingBytes(device, value) {
  const { role } = device;
  const { current, next, rotation } = value;
  if (
    Object.keys(value).some((key) => !['rotation', 'current', 'next'].includes(key)) ||
    typeof rotation !== 'bigint' ||
    rotation < 0n ||
    rotation >= (1n << 64n) - 1n ||
    ![548, 564, 580, 5777].includes(current.nextSignatureBytes) ||
    (role !== 'owner' && role !== 'approver')
  )
    throw Error('Invalid Guardian pairing');
  if (typeof next !== 'string') opening(next);
  const successor = typeof next === 'string' ? next
    : ownerCommitment(device.chainId, rotation + 1n, next.salt, next.publicKey);
  if (!isHexString(successor, 32) || successor === ZeroHash ||
      successor === ownerCommitment(device.chainId, rotation, current.salt, current.publicKey) ||
      (typeof next !== 'string' && (current.publicKey === next.publicKey || current.salt === next.salt)))
    throw Error('Invalid Guardian successor');
  return encodeRlp([
    ...identity(device),
    role === 'owner' ? '0x01' : '0x02',
    toBeHex(rotation),
    ...opening(current),
    successor,
    toBeHex(current.nextSignatureBytes),
  ]);
}

export function readPairing(device, bytes, sending, digest) {
  const raw = hexlify(bytes);
  const [
    chain,
    genesis,
    address,
    initCodeHash,
    tag,
    counter,
    pub,
    salt,
    next,
    length,
  ] = decodeRlp(raw);
  const role = tag === '0x01' ? 'owner' : 'approver';
  const sender = getAddress(address);
  const chainId = BigInt(chain);
  const rotation = BigInt(counter);
  const invitation = !sending && role === 'owner' && !device.address && !device.initCodeHash;
  const current = { publicKey: pub, salt, nextSignatureBytes: Number(length) };
  const value = { rotation, current, next };
  const summary = {
    role,
    sender,
    chainId,
    genesis,
    initCodeHash,
    invitation,
    signingHash: keccak256(raw),
  };
  if (
    (digest && digest !== summary.signingHash) ||
    sending !== (role === device.role) ||
    chainId !== device.chainId ||
    genesis !== device.genesis ||
    (!invitation &&
      (sender !== getAddress(device.address) || initCodeHash !== device.initCodeHash)) ||
    pairingBytes({ ...summary, address: sender }, value) !== raw
  )
    throw Error('Guardian pairing does not match this account or role');
  return {
    kind: 'pair',
    summary,
    value: {
      rotation, current,
      commitment: ownerCommitment(chainId, rotation, salt, pub),
      nextCommitment: next,
    },
  };
}
