import { getAddress } from 'ethers';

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
