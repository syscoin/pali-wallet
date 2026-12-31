import {
  AbiCoder,
  Interface,
  MaxUint256,
  ZeroAddress,
  ZeroHash,
  dataLength,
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
import { decodeAssetTransfer } from '../shared/assetTransfer.ts';

import { permit2Review, swapReview } from './frameSpendingReview.ts';
import {
  assetRouter,
  frameWithdrawalClaim,
  interopCenter,
} from './frameWithdrawalClaim.ts';
import {
  requiresTrue,
  reviewNativeFrameBatch,
} from './nativeFrameCallRequest.mjs';
import type { NevmFrameReview } from './nevmFrameService.ts';

type Action = { data: string; target: string; value: bigint };
const row = (label: string, value: string) => ({ label, value });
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

const direct = 'requestL2TransactionDirect';
const twoBridges = 'requestL2TransactionTwoBridges';
const bridgeHub = new Interface([
  'function requestL2TransactionDirect((uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address)) payable',
  'function requestL2TransactionTwoBridges((uint256,uint256,uint256,uint256,uint256,address,address,uint256,bytes)) payable',
]);

// v33 uses the versioned asset payload even on the first deposit. Check the
// router payload independently of the hub's outer tuple.
function tokenDeposit(payload: string) {
  const registered = ['bytes32', 'bytes'];
  const burnTypes = ['uint256', 'address', 'address'];
  if (payload.startsWith('0x01')) {
    const [asset, burn] = coder.decode(registered, dataSlice(payload, 1));
    const [amount, receiver, token] = coder.decode(burnTypes, burn);
    if (
      asset !== ZeroHash &&
      coder.encode(burnTypes, [amount, receiver, token]) === burn &&
      '0x01' + coder.encode(registered, [asset, burn]).slice(2) === payload
    )
      return { token, amount, receiver, asset };
  }
}

// Decode only the bridge's simple deposits. A matching selector does not
// authenticate a deployment. Other calls retain the generic data review.
function deposit({ data, value }: Action, chainId: 57 | 5700) {
  const testnet = chainId === 5700;
  const symbol = testnet ? ' tSYS' : ' SYS';
  const method = [direct, twoBridges].find((name) =>
    data.startsWith(bridgeHub.getFunction(name)!.selector)
  );
  if (!method) return;
  try {
    const [request] = bridgeHub.decodeFunctionData(method, data);
    const [destination, mint] = request;
    if (
      destination !== BigInt(testnet ? 57057 : 5757) ||
      mint !== value ||
      bridgeHub.encodeFunctionData(method, [request]) !== data
    )
      return;
    const rows = [
      row('Request', 'Review deposit request'),
      row(
        'Requested destination',
        testnet ? 'zkSYS Tanenbaum (57057)' : 'zkSYS (5757)'
      ),
    ];
    if (method === direct) {
      const [, , receiver, amount, calldata, gas, pubdata, deps, refund] =
        request;
      if (
        receiver === ZeroAddress ||
        receiver !== refund ||
        amount <= BigInt(0) ||
        mint < amount ||
        gas === BigInt(0) ||
        pubdata === BigInt(0) ||
        calldata !== '0x' ||
        deps.length !== 0
      )
        return;
      rows.push(
        row('zkSYS recipient', receiver),
        row('Deposit amount', formatEther(amount) + symbol),
        row('Refund recipient', refund),
        row('L2 fee budget', formatEther(mint - amount) + symbol)
      );
    } else {
      const [, , l2Value, gas, pubdata, refund, router, routerValue, payload] =
        request;
      const decoded = tokenDeposit(payload);
      if (
        !decoded ||
        decoded.receiver === ZeroAddress ||
        decoded.receiver !== refund ||
        decoded.token === ZeroAddress ||
        decoded.amount <= BigInt(0) ||
        router === ZeroAddress ||
        routerValue !== BigInt(0) ||
        l2Value !== BigInt(0) ||
        gas === BigInt(0) ||
        pubdata === BigInt(0)
      )
        return;
      rows.push(
        row('zkSYS recipient', decoded.receiver),
        row('L1 token', decoded.token),
        row('Amount in base units', String(decoded.amount)),
        row('Refund recipient', refund),
        row('L2 fee budget', formatEther(mint) + symbol),
        row('Asset router', router),
        row('Asset ID', decoded.asset)
      );
    }
    rows.push(
      row('Contract type', 'Unverified BridgeHub. Check the address.'),
      row('Requested method', method)
    );
    return rows;
  } catch {
    return;
  }
}

function safeTransferReview({ target, data }: Action) {
  const transfer = decodeAssetTransfer(data, target);
  // transferFrom has the same selector for ERC-20 and ERC-721. Keep that
  // ambiguous call on the raw review unless the standard can be verified.
  if (
    !transfer?.from ||
    (transfer.method !== 'safeTransferFrom' &&
      transfer.method !== 'safeBatchTransferFrom')
  )
    return;
  const { method, decoded, items, standard } = transfer;
  // Never summarize a prefix of a longer transfer as the entire request.
  if (items.length > 16)
    return [
      row(
        'Contract call',
        'More than 16 token IDs requested. Check the full call data before approving.'
      ),
    ];
  const rows = [
    row('Requested method', method + '(' + decoded.types.join(',') + ')'),
    row(
      'Contract type',
      'Unverified ' +
        standard +
        ' interface. Check the token contract and recipient.'
    ),
    row('Token contract', transfer.contract),
    row('Token sender', transfer.from),
    row('Recipient', transfer.recipient),
  ];
  for (const [index, item] of items.entries()) {
    const suffix = method === 'safeBatchTransferFrom' ? ' ' + (index + 1) : '';
    rows.push(
      row('Token ID' + suffix, item.tokenId!),
      row('Amount' + suffix, item.units)
    );
  }
  if (decoded.types[decoded.types.length - 1] === 'bytes') {
    const size = dataLength(decoded.inputs[decoded.inputs.length - 1]);
    rows.push(row('Receiver data', size === 1 ? '1 byte' : size + ' bytes'));
  }
  return rows;
}

function describe(
  action: Action,
  chainId: number,
  payer: string,
  batch = false
) {
  const { target, data } = action;
  if (data === '0x') return [];
  if (chainId === 57) {
    const claim = frameWithdrawalClaim(data, action.value);
    if (claim)
      return [
        row('Request', 'Review zkSYS withdrawal claim'),
        row('Source network', 'zkSYS (5757)'),
        row('NEVM recipient', claim.recipient),
        ...(claim.native
          ? [row('Claim amount', formatEther(claim.amount) + ' SYS')]
          : [
              row('Amount in base units', String(claim.amount)),
              row('Origin token', claim.token),
              row('Token origin chain', String(claim.origin)),
            ]),
        row('Fee payer', payer),
        row('Claim handler', target),
        row('Contract type', 'Unverified. Check the handler and asset router.'),
        row('Asset router', claim.router),
        row('zkSYS sender', claim.owner),
        row('Asset ID', claim.asset),
        row('Requested method', 'executeBundle'),
      ];
  }
  if (chainId === 57 || chainId === 5700) {
    const details = deposit(action, chainId);
    if (details) return details;
  }
  if (
    chainId === 5757 &&
    target.toLowerCase() === interopCenter &&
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
  const transfer = safeTransferReview(action);
  if (transfer) return transfer;
  const permission = permit2Review(data);
  if (permission) return permission;
  const approval = summarizeApproval(data, target);
  if (approval)
    return [
      row('Requested method', approval.method),
      ...(batch ? [row('Token contract', approval.tokenContract)] : []),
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
      ...(batch && approval.method === 'approve' && approval.amountUnits === '0'
        ? [
            row(
              'If ERC-20',
              'Revoke this allowance. An NFT contract may approve token ID 0.'
            ),
          ]
        : []),
      ...(batch &&
      approval.method === 'approve' &&
      approval.amountUnits === String(MaxUint256)
        ? [row('If ERC-20', 'Request the maximum allowance.')]
        : []),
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

type BatchAction = {
  calls: readonly (Action & { kind: 'execute' })[];
  kind: 'batch';
  value: bigint;
};

function describeBatch(
  batch: BatchAction,
  chainId: number,
  sender: string,
  amount: (n: bigint) => string
) {
  const { calls, value: total } = reviewNativeFrameBatch(batch.calls, sender);
  if (batch.kind !== 'batch' || batch.value !== total)
    throw Error('Invalid Frame batch value.');
  const rows = [row('Total native value', amount(total))];
  const dataRows: ReturnType<typeof row>[] = [];
  for (const [index, call] of calls.entries()) {
    const number = index + 1;
    // Keep each approval tied to its call, including when the same token
    // is approved and then revoked in a single batch.
    const prefix = number + '. ';
    rows.push(
      row('Call ' + number + ' of ' + calls.length, call.target),
      row(prefix + 'Value', amount(call.value))
    );
    if (requiresTrue(calls, index))
      rows.push(
        row(prefix + 'Return check', 'Requires true. Empty returns fail.')
      );
    const details =
      swapReview(call.data, call.target, sender) ??
      describe(call, chainId, sender, true);
    for (const { label, value } of details)
      rows.push(row(prefix + label, value));
    dataRows.push(row(prefix + 'Call data', call.data));
  }
  return { details: rows, dataRows };
}

export type FrameSiteSummary = {
  action: Action | BatchAction;
  chainId: bigint;
  expectedFeeAsset: string;
  maxFee: bigint;
  maxGas: bigint;
  nonce: bigint;
  rotation: bigint;
  sender: string;
  signatureBytes?: number;
  signingHash: string;
  tip: bigint;
};

export function frameSiteReview(
  origin: string,
  review: FrameSiteSummary,
  prior?: { id: string; maxFee: bigint; signature?: string }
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
  const fee = (n: bigint) =>
    formatEther(n) + (chainId === 5757 ? ' SYS or zkSYS' : ' ' + symbol);
  const batch = 'calls' in action;
  const { details, dataRows } = batch
    ? describeBatch(action, chainId, sender, amount)
    : {
        details: describe(action, chainId, sender),
        dataRows:
          action.data === '0x' ? [] : [row('Call data', hexlify(action.data))],
      };
  const heading =
    details[0]?.label === 'Request' && !prior
      ? details.shift()?.value
      : undefined;
  return {
    title: prior
      ? prior.signature
        ? 'Resubmit signed transaction'
        : 'Replace a submitted transaction'
      : batch
      ? 'Review atomic batch'
      : heading ?? 'Review site transaction',
    button: prior
      ? prior.signature
        ? 'Resubmit'
        : 'Replace'
      : batch
      ? 'Approve and send batch'
      : 'Send now',
    description: prior
      ? prior.signature
        ? 'Send the same signed bytes again. This does not create a second payment.'
        : 'Another transaction was signed for this nonce. Either call could still execute. Verify the earlier transaction before replacing it.'
      : batch
      ? 'A revert or failed return check rolls back all calls and restores prior allowances. You may still pay a fee and rotate your signing key.'
      : 'If the call fails, you may still pay a fee and rotate your signing key.',
    rows: [
      row('Site', origin),
      row('Network', network + ' (' + chainId + ')'),
      ...(prior ? [row('Earlier transaction', prior.id)] : []),
      ...(!batch && (action.value !== BigInt(0) || !details.length)
        ? [row('Value', amount(action.value))]
        : []),
      ...details,
      ...(prior && !prior.signature
        ? [row('Earlier maximum fee', fee(prior.maxFee))]
        : []),
      ...(batch && review.signatureBytes === 548
        ? [row('SHRINCS signature', 'Compact · 548 bytes')]
        : []),
      row('Maximum fee', fee(maxFee)),
      ...(chainId === 5757
        ? [row('Expected fee asset', review.expectedFeeAsset)]
        : []),
      ...(batch ? [] : [row('To', action.target)]),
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
      ...dataRows,
    ],
  };
}
