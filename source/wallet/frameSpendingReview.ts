import {
  decodeMandatorySwap,
  permit2Approvals as permit2,
} from './frameSwapPolicy.mjs';

const row = (label: string, value: string) => ({ label, value });

function timestamp(seconds: bigint) {
  // A uint48 expiry can exceed the range of JavaScript dates.
  return seconds <= BigInt(8640000000000)
    ? String(seconds) +
        ' (' +
        new Date(Number(seconds) * 1000).toISOString() +
        ')'
    : String(seconds) + ' Unix seconds';
}

// A selector identifies a possible ABI, never a trusted deployment.
export function permit2Review(data: string) {
  const method = ['approve', 'lockdown'].find((key) =>
    data.startsWith(permit2.getFunction(key)!.selector)
  );
  if (!method) return;
  try {
    const args = permit2.decodeFunctionData(method, data);
    if (permit2.encodeFunctionData(method, args) !== data) throw Error();
    const rows = [
      row('Requested method', permit2.getFunction(method)!.format()),
      row(
        'Contract type',
        'Unverified Permit2 interface. Check the contract address.'
      ),
    ];
    if (method === 'lockdown') {
      const [pairs] = args;
      if (!pairs.length) throw Error();
      for (let i = 0; i < pairs.length; i++) {
        const [token, spender] = pairs[i];
        rows.push(
          row('Revoke token ' + (i + 1), token),
          row('Revoke spender ' + (i + 1), spender)
        );
      }
    } else {
      const [token, spender, amount, expiration] = args;
      rows.push(
        row('Token', token),
        row('Spender', spender),
        row(
          'Allowance in base units',
          amount === BigInt(0)
            ? '0 (revoke)'
            : amount === (BigInt(1) << BigInt(160)) - BigInt(1)
            ? String(amount) + ' (unlimited)'
            : String(amount)
        ),
        row(
          'Allowance expires',
          expiration === BigInt(0)
            ? '0 (current block timestamp)'
            : timestamp(expiration)
        )
      );
    }
    return rows;
  } catch {
    throw Error('Unrecognized Permit2 approval.');
  }
}

// The batch policy guarantees a literal exact input, a nonzero minimum and
// delivery to the caller. Deployment identity is a separate check.
export function swapReview(data: string, _target: string, sender: string) {
  const swap = decodeMandatorySwap(data, sender);
  if (!swap) return;
  const {
    method,
    v2,
    recipient,
    amount,
    minimum,
    tokens,
    fees,
    deadline,
    prices,
  } = swap;
  return [
    row('Requested method', method),
    row(
      'Contract type',
      'Unverified Universal Router interface. Check the router and token addresses.'
    ),
    row('Swap', v2 ? 'V2 exact input' : 'V3 exact input'),
    row('Token path', tokens.join(' → ')),
    ...(fees.length ? [row('Pool fees in millionths', fees.join(', '))] : []),
    row('Input in base units', String(amount)),
    row('Minimum output in base units', String(minimum)),
    row(
      'Recipient',
      BigInt(recipient) === BigInt(1) ? sender + ' (caller)' : recipient
    ),
    row('Payer', sender + ' (account via Permit2)'),
    row(
      'Swap deadline',
      deadline === undefined ? 'No deadline' : timestamp(deadline)
    ),
    ...(prices?.length
      ? [row('Per-hop minimum prices × 10³⁶', prices.join(', '))]
      : []),
  ];
}
