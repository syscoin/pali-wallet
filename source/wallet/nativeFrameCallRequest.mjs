import { ZeroAddress, concat, dataSlice, getAddress, id } from 'ethers';

export const MAX_FRAME_BATCH_CALLS = 8;
export const MAX_FRAME_BATCH_DATA_BYTES = 24 * 1024;

const permit2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const zeroAmount = '0'.repeat(64);

// ERC-721 shares approve and transferFrom with ERC-20. A lone approve
// cannot tell us whether the caller expects a boolean or no return data.
export function requiresTrue(calls, index) {
  const call = calls[index];
  if (call.value !== 0n || call.data.length !== 138) return false;
  if (/^0xa9059cbb0{24}/.test(call.data)) return true;
  if (!/^0x095ea7b30{24}/.test(call.data)) return false;
  const spender = '0x' + call.data.slice(34, 74);
  if (spender === permit2) return true;

  // For direct pulls, check both ends of approve → spender → clear.
  const clearing = call.data.endsWith(zeroAmount);
  const step = clearing ? -1 : 1;
  const other = calls[index + 2 * step];
  return (
    calls[index + step]?.target.toLowerCase() === spender &&
    other?.target === call.target &&
    other.value === 0n &&
    other.data.length === 138 &&
    other.data.startsWith(call.data.slice(0, 74)) &&
    other.data.endsWith(zeroAmount) !== clearing
  );
}

// Packed account dispatch uses the rest of the frame as the payload.
const checkedTag = dataSlice(
  id('PaliFrameAccount.executeChecked.packed.v1'),
  0,
  4
);
const checkedHeaderBytes = 4 + 20;

// Only the wallet can introduce a self call, after validating the original
// external requests. The account keeps msg.sender when it calls the token.
export function encodeBatchCall(calls, index) {
  const call = calls[index];
  if (!requiresTrue(calls, index)) return call;
  return {
    target: null,
    value: 0n,
    data: concat([checkedTag, call.target, call.data]),
  };
}

// Reconstruct the original requests before applying the same sequence policy
// as signing. A selector match alone cannot establish that a wrapper belongs
// here, e.g. a lone ERC-721 approval has the same selector as an ERC-20 grant.
export function decodeBatchCalls(frames, sender) {
  const actions = frames.map(({ mode, flags, target, value, data }, index) => {
    if (mode !== 2 || flags !== (index + 1 < frames.length ? 4 : 0))
      throw Error('Invalid atomic Frame group.');
    if (target !== null) return { kind: 'execute', target, value, data };
    if (
      value !== 0n ||
      typeof data !== 'string' ||
      data.length < 2 + 2 * checkedHeaderBytes ||
      data.length > 2 + 2 * (checkedHeaderBytes + MAX_FRAME_BATCH_DATA_BYTES) ||
      dataSlice(data, 0, 4) !== checkedTag
    )
      throw Error('Invalid checked token call.');
    return {
      kind: 'execute',
      target: dataSlice(data, 4, checkedHeaderBytes),
      value,
      data: dataSlice(data, checkedHeaderBytes),
    };
  });
  const { calls } = reviewNativeFrameBatch(actions, sender);
  for (const [index, frame] of frames.entries()) {
    const expected = encodeBatchCall(calls, index);
    if (
      expected.target !==
        (frame.target === null ? null : getAddress(frame.target)) ||
      expected.data !== frame.data.toLowerCase()
    )
      throw Error('Unexpected checked token call.');
  }
  return calls;
}

// Freeze the ordered calls before quoting or consulting another RPC.
// The aggregate value is derived here, never taken from the site.
export function reviewNativeFrameBatch(calls, sender) {
  if (
    !Array.isArray(calls) ||
    !calls.length ||
    calls.length > MAX_FRAME_BATCH_CALLS
  )
    throw Error('Invalid Frame batch size.');
  const reviewed = [];
  let total = 0n;
  let bytes = 0;
  const count = calls.length;
  for (let i = 0; i < count; i++) {
    const { kind, target, value, data, requireTrue } = calls[i];
    const to = getAddress(target);
    if (
      kind !== 'execute' ||
      requireTrue !== undefined ||
      to === ZeroAddress ||
      to === getAddress(sender) ||
      typeof value !== 'bigint' ||
      value < 0n ||
      total + value >= 1n << 256n ||
      typeof data !== 'string' ||
      data.length > 2 + 2 * MAX_FRAME_BATCH_DATA_BYTES ||
      !/^0x(?:[0-9a-f]{2})*$/i.test(data)
    )
      throw Error('Invalid Frame batch call.');
    total += value;
    bytes += (data.length - 2) / 2;
    if (bytes > MAX_FRAME_BATCH_DATA_BYTES)
      throw Error('Frame batch data is too large.');
    reviewed.push(
      Object.freeze({
        kind,
        target: to,
        value,
        data: data.toLowerCase(),
      })
    );
  }
  return Object.freeze({
    kind: 'batch',
    calls: Object.freeze(reviewed),
    value: total,
  });
}

const allowed = new Set(['from', 'to', 'value', 'data']);
const address = /^0x[0-9a-f]{40}$/i;
const quantity = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i;

/**
 * The app requests one call. Sender selection, network, fee policy, nonce,
 * verifier, deployment and rotation are resolved by the wallet, not by the app.
 *
 * @param {unknown} request
 * @param {string} sender
 */
export function normalizeNativeFrameCall(request, sender) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    Object.keys(request).some((key) => !allowed.has(key)) ||
    !Object.hasOwn(request, 'from') ||
    !Object.hasOwn(request, 'to')
  ) {
    throw Error('A Frame request must contain a single application call.');
  }
  const input = /** @type {{
    from: unknown, to: unknown, data?: unknown, value?: unknown
  }} */ (request);
  const { from, to } = input;
  const data = Object.hasOwn(input, 'data') ? input.data : undefined;
  const value = Object.hasOwn(input, 'value') ? input.value : undefined;
  if (
    typeof from !== 'string' ||
    !address.test(from) ||
    getAddress(from) !== getAddress(sender)
  )
    throw Error('Requested sender is not the selected Frame account.');
  if (typeof to !== 'string' || !address.test(to))
    throw Error('A Frame call requires an explicit recipient.');
  const target = getAddress(to);
  if (target === getAddress(sender))
    throw Error('Frame policy actions require separate wallet approval.');
  if (
    data !== undefined &&
    (typeof data !== 'string' ||
      data.length > 65536 ||
      !/^0x(?:[0-9a-f]{2})*$/i.test(data))
  )
    throw Error('Enter complete hex bytes for the application call.');
  if (
    value !== undefined &&
    (typeof value !== 'string' || !quantity.test(value))
  )
    throw Error('Frame call value must be an unsigned hexadecimal quantity.');
  return {
    kind: /** @type {const} */ ('execute'),
    target,
    data: typeof data === 'string' ? data.toLowerCase() : '0x',
    value: typeof value === 'string' ? BigInt(value) : 0n,
  };
}
