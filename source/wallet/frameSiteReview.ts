import {
  AbiCoder,
  Interface,
  ZeroAddress,
  ZeroHash,
  dataSlice,
  formatEther,
  getAddress,
  getBytes,
  hexlify,
  id,
} from 'ethers';

import {
  APPROVAL_METHOD_SIGNATURES,
  summarizeApproval,
} from '../shared/approval.ts';

import type { NevmFrameReview } from './nevmFrameService.ts';

type Action = { data: string; target: string; value: bigint };
const row = (label: string, value: string) => ({ label, value });
const interop = '0x000000000000000000000000000000000001000d';
const assetRouter = '0x0000000000000000000000000000000000010003';
const bundle = new Interface([
  'function sendBundle(bytes,(bytes,bytes,bytes[])[],bytes[]) payable',
  'function indirectCall(uint256)',
  'function interopCallValue(uint256)',
  'function interopBundleSalt(bytes32)',
]);
const coder = AbiCoder.defaultAbiCoder();
const remoteTransfer = 'transferRemote(uint32,bytes32,uint256)';

// Only describe the single L2 to NEVM withdrawal shape emitted by the v33
// bridge. Reconstruct the whole bundle, including attributes and nested bytes,
// before showing a recipient, since ABI decoders can ignore extra data.
function withdrawal({ data, value }: Action) {
  const fail = () => {
    throw Error('Unrecognized zkSYS withdrawal.');
  };
  try {
    const [destination, calls, attributes] = bundle.decodeFunctionData(
      'sendBundle',
      data
    );
    if (
      destination !== '0x00010000013900' ||
      calls.length !== 1 ||
      attributes.length !== 1
    )
      return fail();
    const [to, payload] = calls[0];
    if (
      to !== '0x000100000014' + assetRouter.slice(2) ||
      !payload.startsWith('0x01')
    )
      return fail();
    const [asset, burn] = coder.decode(
      ['bytes32', 'bytes'],
      dataSlice(payload, 1)
    );
    const types = ['uint256', 'address', 'address'];
    const [amount, receiver, token] = coder.decode(types, burn);
    if (
      receiver === ZeroAddress ||
      asset === ZeroHash ||
      amount <= BigInt(0) ||
      value !== (token === ZeroAddress ? amount : BigInt(0))
    )
      return fail();
    const [salt] = bundle.decodeFunctionData(
      'interopBundleSalt',
      attributes[0]
    );
    const expected = bundle.encodeFunctionData('sendBundle', [
      destination,
      [
        [
          to,
          '0x01' +
            coder
              .encode(
                ['bytes32', 'bytes'],
                [asset, coder.encode(types, [amount, receiver, token])]
              )
              .slice(2),
          [
            bundle.encodeFunctionData('indirectCall', [value]),
            bundle.encodeFunctionData('interopCallValue', [0]),
          ],
        ],
      ],
      [bundle.encodeFunctionData('interopBundleSalt', [salt])],
    ]);
    if (data !== expected) return fail();
    return [
      row('Request', 'Withdraw to Syscoin NEVM (57)'),
      row('NEVM recipient', receiver),
      ...(token === ZeroAddress
        ? []
        : [
            row('L2 token', token),
            row('Amount in base units', String(amount)),
          ]),
      row('Asset ID', asset),
    ];
  } catch {
    return fail();
  }
}

function describe(action: Action, chainId: number) {
  const { target, data } = action;
  if (data === '0x') return [];
  if (
    chainId === 5757 &&
    target.toLowerCase() === interop &&
    data.startsWith(bundle.getFunction('sendBundle')!.selector)
  )
    return withdrawal(action);
  // These Hyperlane routes encode an EVM recipient in the low 20 bytes.
  // A method selector describes the requested call, not the router's identity.
  const domain = chainId === 57 ? 1 : chainId === 5700 ? 11155111 : undefined;
  if (
    domain !== undefined &&
    data.startsWith(id(remoteTransfer).slice(0, 10)) &&
    getBytes(data).length === 100 &&
    BigInt(dataSlice(data, 4, 36)) === BigInt(domain) &&
    dataSlice(data, 36, 48) === '0x' + '00'.repeat(12)
  ) {
    return [
      row(
        'Requested destination',
        domain === 1 ? 'Ethereum (1)' : 'Sepolia (11155111)'
      ),
      row('Recipient', getAddress(dataSlice(data, 48, 68))),
      row('Amount in base units', String(BigInt(dataSlice(data, 68)))),
      row('Requested method', remoteTransfer),
      row(
        'Contract type',
        'Unverified. Check the router and token before signing.'
      ),
    ];
  }
  const approval = summarizeApproval(data, target);
  if (approval)
    return [
      row('Requested method', approval.method),
      row('Spender or operator', approval.authority),
      ...(approval.approved !== undefined
        ? [row('All assets', approval.approved ? 'Allow' : 'Revoke')]
        : [
            row(
              'Raw amount or token ID',
              approval.isUnlimited
                ? 'Maximum (' + approval.amountUnits + ')'
                : String(approval.amountUnits)
            ),
          ]),
      row(
        'Contract type',
        'Unverified. Check the contract and the authority before signing.'
      ),
    ];
  if (
    Object.values(APPROVAL_METHOD_SIGNATURES).some((selector) =>
      data.startsWith(selector)
    )
  )
    throw Error('Unrecognized token approval.');
  if (
    data.startsWith(id('transfer(address,uint256)').slice(0, 10)) &&
    getBytes(data).length === 68 &&
    dataSlice(data, 4, 16) === '0x' + '00'.repeat(12)
  ) {
    return [
      row('Requested method', 'transfer(address,uint256)'),
      row('Recipient', getAddress(dataSlice(data, 16, 36))),
      row('Amount in base units', String(BigInt(dataSlice(data, 36)))),
    ];
  }
  return [
    row(
      'Contract call',
      'Pali cannot describe this call. Verify the exact data before approving.'
    ),
  ];
}

export type FrameSiteSummary = {
  action: Action;
  chainId: bigint;
  expectedFeeAsset: string;
  maxFee: bigint;
  maxGas: bigint;
  nonce: bigint;
  rotation: bigint;
  sender: string;
  signingHash: string;
  tip: bigint;
};

export function frameSiteReview(
  origin: string,
  review: FrameSiteSummary,
  prior?: { id: string; signature?: string }
): NevmFrameReview {
  const { sender, action, maxGas, maxFee, tip } = review;
  const chainId = Number(review.chainId);
  const network =
    chainId === 5757
      ? 'zkSYS'
      : chainId === 57
      ? 'Syscoin NEVM'
      : 'Tanenbaum NEVM';
  const symbol = chainId === 5700 ? 'tSYS' : 'SYS';
  const amount = (n: bigint) => formatEther(n) + ' ' + symbol;
  const details = describe(action, chainId);
  const heading =
    details[0]?.label === 'Request' && !prior
      ? details.shift()?.value
      : undefined;
  return {
    title: prior
      ? prior.signature
        ? 'Resubmit signed transaction'
        : 'Replace a submitted transaction'
      : heading ?? 'Review site transaction',
    button: prior ? (prior.signature ? 'Resubmit' : 'Replace') : 'Send now',
    description: prior
      ? prior.signature
        ? 'Send the same signed bytes again. This does not create a second payment.'
        : 'Another transaction was signed for this nonce. Either call could still execute. Verify the earlier transaction before replacing it.'
      : 'If the call fails, you may still pay a fee and rotate your signing key.',
    rows: [
      row('Site', origin),
      row('Network', network + ' (' + chainId + ')'),
      ...(prior ? [row('Earlier transaction', prior.id)] : []),
      ...(action.value !== BigInt(0) || !details.length
        ? [row('Value', amount(action.value))]
        : []),
      ...details,
      row(
        'Maximum fee',
        formatEther(maxFee) +
          (chainId === 5757 ? ' SYS or zkSYS' : ' ' + symbol)
      ),
      ...(chainId === 5757
        ? [row('Expected fee asset', review.expectedFeeAsset)]
        : []),
      row('To', action.target),
      row('From', sender),
      row('Gas limit', String(maxGas)),
      row('Maximum tip per gas', amount(tip)),
      row('Nonce', String(review.nonce)),
      row(
        'Signing key changes',
        review.rotation === BigInt(0)
          ? '0 (original key)'
          : String(review.rotation)
      ),
      ...(action.data === '0x' ? [] : [row('Call data', hexlify(action.data))]),
    ],
  };
}
