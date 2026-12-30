import { ZeroHash, getAddress, keccak256, toQuantity } from 'ethers';

import { guardianDeployment } from './guardianDeployment.mjs';
import { nevmGuardianDeployment, NEVM_GUARDIAN_PROFILE } from './nevmGuardianDeployment.mjs';

// These are NEVM execution genesis hashes. The Syscoin UTXO genesis hashes
// used to derive payment addresses describe a different chain.
const networks = new Map([
  [57, '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666'],
  [5700, '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c'],
]);
const admitted = new WeakSet();

// Chain selection is part of local policy. A caller supplying creation code
// and a matching hash alone cannot activate another signing domain.
export function isNevmProfile(profile, chainId) {
  return admitted.has(profile) && profile.chainId === chainId;
}

export function isNevmGuardianProfile(profile, chainId) {
  return isNevmProfile(profile, chainId) &&
    profile.accountProfile === NEVM_GUARDIAN_PROFILE;
}

export function word(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value))
    throw new Error('Invalid NEVM word');
  return value.toLowerCase();
}

export function quantity(value) {
  if (
    typeof value !== 'string' ||
    !/^0x(0|[1-9a-f][0-9a-f]{0,63})$/.test(value)
  )
    throw new Error('Invalid NEVM quantity');
  return BigInt(value);
}

export async function loadNevmProfile(request, pins) {
  if (pins?.enabled !== true || !networks.has(pins.chainId))
    throw new Error('NEVM Frames disabled');
  const accountProfile = pins.accountProfile;
  const deployment = accountProfile === undefined
    ? guardianDeployment
    : accountProfile === NEVM_GUARDIAN_PROFILE
    ? nevmGuardianDeployment
    : null;
  if (!deployment)
    throw new Error('Unknown NEVM account profile');
  const chainId = BigInt(pins.chainId);
  const genesisHash = word(pins.genesisHash);
  if (genesisHash !== networks.get(pins.chainId))
    throw new Error('Unknown NEVM genesis');
  const chain = toQuantity(chainId);
  const [network, genesis, status] = await Promise.all([
    request('eth_chainId', []),
    request('eth_getBlockByNumber', ['0x0', false]),
    request('eth_getFrameStatus', []),
  ]);
  if (
    network !== chain ||
    status?.chainId !== chain ||
    genesis?.number !== '0x0' ||
    word(genesis.hash) !== genesisHash ||
    word(status.genesisHash) !== genesisHash ||
    status.active !== true ||
    status.type !== '0x6' ||
    status.frameProfile !== 'eip8141' ||
    status.frameFeeAsset?.kind !== 'nativeSys' ||
    Object.keys(status.frameFeeAsset).length !== 1
  )
    throw new Error('NEVM Frame domain is unavailable');
  const blockHash = word(status.blockHash);
  const number = toQuantity(quantity(status.blockNumber));
  const header = await request('eth_getBlockByNumber', [number, false]);
  if (
    blockHash === ZeroHash ||
    header?.number !== number ||
    word(header.hash) !== blockHash
  )
    throw new Error('NEVM Frame status is stale');
  const { implementation, implementationHash, creationCode, creationCodeHash } =
    deployment;
  const proxyHash = keccak256(
    '0x363d3d373d3d3d363d73' +
      implementation.slice(2) +
      '5af43d82803e903d91602b57fd5bf3'
  );
  const profile = Object.freeze({
    chainId,
    genesisHash,
    blockHash,
    number,
    baseFee: quantity(header.baseFeePerGas),
    blockGasLimit:
      header.gasLimit === undefined ? undefined : quantity(header.gasLimit),
    implementation: getAddress(implementation),
    implementationHash,
    proxyHash,
    creationCode,
    creationCodeHash,
    ...(accountProfile === NEVM_GUARDIAN_PROFILE && {
      accountProfile,
    }),
  });
  admitted.add(profile);
  return profile;
}
