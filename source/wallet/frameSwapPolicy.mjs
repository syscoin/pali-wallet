import {
  AbiCoder,
  Interface,
  ZeroAddress,
  dataSlice,
  getAddress,
  getBytes,
} from 'ethers';

const PERMIT2 = getAddress('0x000000000022d473030f116ddee9f6b43ac78ba3');
const MAX_WINDOW = 30n * 60n;
const coder = AbiCoder.defaultAbiCoder();
const router = new Interface([
  'function execute(bytes,bytes[],uint256) payable',
  'function execute(bytes,bytes[]) payable',
]);
const erc20 = new Interface(['function approve(address,uint256)']);
export const permit2Approvals = new Interface([
  'function approve(address token,address spender,uint160 amount,uint48 expiration)',
  'function lockdown((address token,address spender)[] approvals)',
]);
const methods = ['execute(bytes,bytes[],uint256)', 'execute(bytes,bytes[])'];
const approvals = new Set([
  erc20.getFunction('approve').selector,
  permit2Approvals.getFunction('approve').selector,
  permit2Approvals.getFunction('lockdown').selector,
]);

function reject() {
  throw Error('Unsupported Universal Router batch.');
}

// Use the same decoder for authorization and display. A recognized selector
// with unsupported semantics must never fall back to an opaque raw call.
export function decodeMandatorySwap(data, sender) {
  const method = methods.find((key) =>
    data.startsWith(router.getFunction(key).selector)
  );
  if (!method) return;
  try {
    const args = router.decodeFunctionData(method, data);
    const [commands, inputs, deadline] = args;
    if (
      (commands !== '0x08' && commands !== '0x00') ||
      inputs.length !== 1 ||
      deadline === 0n ||
      router.encodeFunctionData(method, args) !== data
    )
      reject();

    const v2 = commands === '0x08';
    const types = [
      'address',
      'uint256',
      'uint256',
      v2 ? 'address[]' : 'bytes',
      'bool',
    ];
    // Current routers append per-hop minimum prices. Older deployments omit them.
    if (BigInt(dataSlice(inputs[0], 96, 128)) === 192n) types.push('uint256[]');
    const values = coder.decode(types, inputs[0]);
    if (coder.encode(types, values) !== inputs[0]) reject();
    const [recipient, amount, minimum, path, payerIsUser, prices] = values;

    // Permit2 reserves uint160.max for unlimited allowances. Zero, the
    // resolution register and whole-balance sentinels are not literal inputs.
    if (
      !payerIsUser ||
      (BigInt(recipient) !== 1n && recipient !== getAddress(sender)) ||
      minimum === 0n ||
      amount === 0n ||
      amount === (1n << 128n) - 1n ||
      amount >= (1n << 160n) - 1n
    )
      reject();

    const tokens = [];
    const fees = [];
    if (v2) {
      tokens.push(...path);
    } else {
      const bytes = getBytes(path);
      if ((bytes.length - 20) % 23 !== 0) reject();
      for (let at = 0; at < bytes.length; at += 23) {
        if (at) fees.push(String(BigInt(dataSlice(bytes, at - 3, at))));
        tokens.push(getAddress(dataSlice(bytes, at, at + 20)));
      }
    }
    if (
      tokens.length < 2 ||
      tokens.includes(ZeroAddress) ||
      (prices?.length && prices.length !== tokens.length - 1)
    )
      reject();
    return {
      method,
      v2,
      recipient,
      amount,
      minimum,
      tokens,
      fees,
      deadline,
      prices,
    };
  } catch {
    reject();
  }
}

function tokenApproval(call, token, amount) {
  return (
    call.target === token &&
    call.value === 0n &&
    call.data === erc20.encodeFunctionData('approve', [PERMIT2, amount])
  );
}

function checkGrant(call, token, spender, amount) {
  if (call.target !== PERMIT2 || call.value !== 0n) reject();
  const args = permit2Approvals.decodeFunctionData('approve', call.data);
  const expiration = args[3];
  if (
    call.data !==
    permit2Approvals.encodeFunctionData('approve', [
      token,
      spender,
      amount,
      expiration,
    ])
  )
    reject();
  return expiration;
}

function checkRevoke(call, token, spender) {
  if (call.target !== PERMIT2 || call.value !== 0n) reject();
  if (call.data.startsWith(permit2Approvals.getFunction('lockdown').selector)) {
    const args = permit2Approvals.decodeFunctionData('lockdown', call.data);
    if (
      call.data !== permit2Approvals.encodeFunctionData('lockdown', args) ||
      !args[0].some(([t, s]) => t === token && s === spender)
    )
      reject();
  } else if (checkGrant(call, token, spender, 0n) !== 0n) reject();
}

// All arguments here are already normalized and frozen by reviewNativeFrameBatch.
// Keep the pure structural check independent of the local clock for exact retries.
function inspect(calls, sender) {
  let swap;
  let index;
  const approvalIndices = [];
  for (const [i, call] of calls.entries()) {
    const decoded = decodeMandatorySwap(call.data, sender);
    if (decoded) {
      if (swap || call.value !== 0n) reject();
      swap = decoded;
      index = i;
    }
    if (approvals.has(call.data.slice(0, 10)) || call.target === PERMIT2)
      approvalIndices.push(i);
  }
  if (!swap) return;
  const { deadline, amount, tokens } = swap;
  if (!approvalIndices.length) return { deadline };
  const token = tokens[0];
  const spender = calls[index].target;
  // Never leave an intervening application call a window to spend the grant.
  if (
    deadline === undefined ||
    approvalIndices.length !== 4 ||
    approvalIndices.some((pos, i) => pos !== index + [-2, -1, 1, 2][i]) ||
    !tokenApproval(calls[index - 2], token, amount) ||
    !tokenApproval(calls[index + 2], token, 0n)
  )
    reject();
  try {
    const expiration = checkGrant(calls[index - 1], token, spender, amount);
    // Expiry zero means the block timestamp in Permit2, which covers this batch.
    if (expiration !== 0n && expiration < deadline) reject();
    checkRevoke(calls[index + 1], token, spender);
    return { deadline, expiration };
  } catch {
    reject();
  }
}

export function assertMandatorySwapCalls(calls, sender) {
  inspect(calls, sender);
}

export function assertSwapWindow(calls, sender, blockTimestamp) {
  const swap = inspect(calls, sender);
  if (!swap || swap.deadline === undefined) return;
  if (
    typeof blockTimestamp !== 'bigint' ||
    blockTimestamp < 0n ||
    swap.deadline <= blockTimestamp ||
    swap.deadline > blockTimestamp + MAX_WINDOW ||
    (swap.expiration !== undefined &&
      swap.expiration > blockTimestamp + MAX_WINDOW)
  )
    throw Error(
      'Swap deadline and approval must be within 30 minutes of the current block.'
    );
}
