import { Interface, getAddress, hexlify, keccak256 } from 'ethers';

import {
  decodeGuardianTransfer,
  guardianErc20,
  guardianToken,
} from './guardianToken.mjs';

export class GuardianFundingShortfall extends Error {}

const tankInterface = new Interface([
  'function creditOf(address) view returns (uint256)',
  'function totalCredits() view returns (uint256)',
]);

function hashWord(value, name) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value))
    throw new Error('Invalid Frame ' + name);
  return value.toLowerCase();
}

function wordAmount(value) {
  return BigInt(hashWord(value, 'tank credit word'));
}

export function frameGasTankPins(pin) {
  const address = getAddress(pin.address);
  const runtimeHash = hashWord(pin.runtimeHash, 'tank runtime hash');
  if (
    address.toLowerCase() !== '0xb49943ea232624dd4aa63e18186076c6c99a68ef' ||
    runtimeHash !==
      '0x041faf31b2f3576502f25fd5d106eaf411611e42dc996c28872abe487cb6e269'
  )
    throw new Error('Invalid Frame gas tank deployment');
  return Object.freeze({ address, runtimeHash });
}

// Only the wallet's locally trusted chain manifest supplies these pins. The
// pinned runtime includes the immutable zkSYS token address. All reads must
// use the same canonical block as the account state and native balance.
export async function readFrameTankCredit(request, pin, payer, at) {
  if (!pin) return null;
  if (!(await hasPinnedTankRuntime(request, pin, at)))
    throw new Error('Pinned Frame gas tank is unavailable');
  const [credit, total] = await Promise.all(
    [
      tankInterface.encodeFunctionData('creditOf', [payer]),
      tankInterface.encodeFunctionData('totalCredits'),
    ].map((data) => request('eth_call', [{ to: pin.address, data }, at]))
  );
  const available = wordAmount(credit);
  if (available > wordAmount(total))
    throw new Error('Invalid Frame gas tank credit');
  return available;
}

// A queue reserves no tokens. Check its proposed transfer now and again
// when the owner and approver independently review the actual release.
export async function checkFrameTokenBalance(request, payer, action, at) {
  const actionToFund =
    action.kind === 'queueProtected' ? action.release?.action : action;
  const calls =
    actionToFund?.kind === 'batch' ? actionToFund.calls : [actionToFund];
  // All transfers spend from the same balance. Do not count a single
  // balance snapshot once per call or assume an earlier call credits it.
  let amount;
  for (const call of calls) {
    if (
      call?.kind !== 'execute' ||
      call.value !== 0n ||
      getAddress(call.target) !== guardianToken.address
    )
      continue;
    const input = hexlify(call.data);
    if (!input.startsWith(guardianErc20.getFunction('transfer').selector))
      continue;
    amount = (amount ?? 0n) + decodeGuardianTransfer(input)[1];
  }
  if (amount === undefined) return;
  const data = guardianErc20.encodeFunctionData('balanceOf', [payer]);
  const raw = await request('eth_call', [
    { to: guardianToken.address, data },
    at,
  ]);
  if (BigInt(hashWord(raw, 'zkSYS balance')) < amount)
    throw new GuardianFundingShortfall(
      'Not enough spendable zkSYS. Prepaid credit covers fees only.'
    );
}

async function hasPinnedTankRuntime(request, pin, at) {
  const code = await request('eth_getCode', [pin.address, at]);
  return code !== '0x' && keccak256(code) === pin.runtimeHash;
}

// An included receipt can pay from a different source than the earlier
// quote. This verifies only the reported asset at the canonical snapshot,
// not the current credit. An unverified label must never become SYS by default.
/** @returns {Promise<'SYS' | 'zkSYS' | null>} */
export async function readFramePaidAsset(request, pin, asset, at) {
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return null;
  if (asset.kind === 'nativeSys' && Object.keys(asset).length === 1)
    return 'SYS';
  if (
    asset.kind !== 'prepaidZkSys' ||
    Object.keys(asset).length !== 2 ||
    !pin ||
    typeof asset.tank !== 'string'
  )
    return null;
  try {
    if (getAddress(asset.tank) !== pin.address) return null;
    return (await hasPinnedTankRuntime(request, pin, at)) ? 'zkSYS' : null;
  } catch {
    return null;
  }
}

// Check the reviewed cap conservatively. The node chooses the actual asset
// at inclusion; the quote neither writes a fee selector into the Frame nor
// treats liquid ERC-20 tokens as prepaid tank credit.
export function quoteFrameFunding(
  { balance, tankCredit, baseFee },
  nativeValue,
  maxFee,
  tip,
  maxGas
) {
  if (balance < nativeValue)
    throw new GuardianFundingShortfall('Not enough SYS for this amount.');
  if (
    balance - nativeValue < maxFee &&
    (tankCredit === null || tankCredit < maxFee)
  )
    throw new GuardianFundingShortfall(
      tankCredit === null
        ? 'Not enough SYS for the maximum fee.'
        : 'Neither your available SYS nor prepaid zkSYS credit covers the maximum fee.'
    );
  if (tankCredit === null) return { expectedFeeAsset: 'SYS' };
  if (
    maxFee < baseFee * maxGas ||
    maxFee / maxGas < tip ||
    maxFee / maxGas >= 1n << 128n
  )
    throw new Error('Frame fee cap does not fit the reviewed gas and price');
  // The guest caps the aggregate priority fee by the remaining headroom.
  // The reservation is a snapshot. Only a receipt determines the amount paid.
  const priced = (baseFee + tip) * maxGas;
  const reservation = priced < maxFee ? priced : maxFee;
  return {
    reservation,
    expectedFeeAsset:
      reservation > 0n && tankCredit >= reservation ? 'zkSYS' : 'SYS',
  };
}
