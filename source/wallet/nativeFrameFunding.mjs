import { Interface, getAddress, keccak256 } from 'ethers';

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
  if (address === '0x' + '00'.repeat(20) || runtimeHash === '0x' + '00'.repeat(32))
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
export function quoteFrameFunding({ balance, tankCredit }, nativeValue, maxFee) {
  if (balance < nativeValue)
    throw new Error('Native SYS balance does not cover the call value');
  if (maxFee > 0n && tankCredit !== null && tankCredit >= maxFee)
    return 'zkSYS';
  if (balance - nativeValue < maxFee)
    throw new Error(
      tankCredit === null
        ? 'Native SYS balance does not cover the call value and total fee cap'
        : 'Neither the zkSYS gas tank nor the SYS balance covers the full fee cap'
    );
  return 'SYS';
}
