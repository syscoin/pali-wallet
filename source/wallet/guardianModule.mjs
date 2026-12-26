import {
  AbiCoder, ZeroAddress, ZeroHash, concat, getAddress, getBytes,
  getCreate2Address, hexlify, id, isHexString, keccak256, toBeHex,
} from 'ethers';
import { NATIVE_ACCOUNT_FACTORY } from './eip8141NativeAccount.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';

const abi = AbiCoder.defaultAbiCoder();

// The Solidity 0.8.28 immutable offsets apply only to this exact bootstrap.
// Compute the expected code locally, never from the module being inspected.
function deployment(pins, account, guardian, delay, window) {
  const code = hexlify(pins.recoveryInitCode);
  if (
    pins.chainId !== 5757n ||
    pins.creationCodeHash !== guardianDeployment.creationCodeHash ||
    keccak256(code) !== '0x4268f0a4914164960e8c655b0a4e8d5bce8421b43299f5dbbf2ae9cac126194e'
  )
    throw Error('Unexpected Guardian recovery bootstrap');
  const init = concat([
    code,
    abi.encode(
      ['address', 'address[]', 'uint256', 'uint48', 'uint48'],
      [account, [guardian], 1n, delay, window]
    ),
  ]);
  const runtime = getBytes(code).slice(935);
  for (const [value, offsets] of [
    [account, [513, 1545, 1969, 2164, 2620, 2784, 3048, 3448, 3582, 3711, 4093, 4222]],
    [1n, [297, 3843]],
    [delay, [595, 1504]],
    [window, [350, 1721, 3396]],
  ]) {
    const word = getBytes(toBeHex(value, 32));
    for (const pos of offsets) runtime.set(word, pos);
  }
  return {
    recovery: getCreate2Address(NATIVE_ACCOUNT_FACTORY, ZeroHash, keccak256(init)),
    recoveryHash: keccak256(runtime),
    data: concat([ZeroHash, init]),
  };
}

export function guardianRecoveryProfile(options, pins = guardianDeployment) {
  const account = getAddress(options.account),
    guardian = getAddress(options.guardian);
  const { delay, window, threshold } = options;
  if (
    (threshold !== undefined && threshold !== 1n && threshold !== 1) ||
    account === ZeroAddress ||
    guardian === ZeroAddress ||
    account === guardian ||
    ![delay, window].every((v) => typeof v === 'bigint' && v > 0n && v < 1n << 48n)
  )
    throw Error('Invalid Guardian recovery configuration');
  return { account, guardian, delay, window, ...deployment(pins, account, guardian, delay, window) };
}

// Public storage identifies the contact. The wallet independently recomputes
// both the constructor address and every immutable in the runtime at this block.
export async function readGuardianModule(request, at, account, recovery, code) {
  async function read(signature, arg = '') {
    const data = id(signature).slice(0, 10) + arg;
    const result = await request('eth_call', [{ to: recovery, data }, at]);
    if (!isHexString(result, 32)) throw Error('Invalid recovery module response');
    return BigInt(result);
  }
  const [runtime, owner, sole, threshold, delay, window] = await Promise.all([
    code ?? request('eth_getCode', [recovery, at]),
    read('account()'), read('singleGuardian()'), read('threshold()'), read('delay()'), read('window()'),
  ]);
  if (owner !== BigInt(account) || !sole || sole >> 160n)
    throw Error('Unexpected recovery module configuration');
  const guardian = getAddress(toBeHex(sole, 20));
  const profile = guardianRecoveryProfile({ account, guardian, threshold, delay, window });
  if (recovery !== profile.recovery) throw Error('Unexpected recovery module address');
  if (keccak256(runtime) !== profile.recoveryHash) throw Error('Unexpected recovery module runtime');
  if (await read('isGuardian(address)', toBeHex(sole, 32).slice(2)) !== 1n)
    throw Error('Unexpected recovery configuration');
  return profile;
}
