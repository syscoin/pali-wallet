import {
  AbiCoder,
  Interface,
  ZeroAddress,
  dataSlice,
  keccak256,
  solidityPackedKeccak256,
} from 'ethers';

const handler = new Interface([
  'function executeBundle(bytes,(uint256 chainId,uint256 l1BatchNumber,uint256 l2MessageIndex,(uint16 txNumberInBatch,address sender,bytes data) message,bytes32[] proof))',
  'function finalizeDeposit(uint256,bytes32,bytes)',
]);
const bundleType = [
  '(bytes1 version,uint256 source,uint256 destination,bytes32 baseAsset,bytes32 bundleSalt,(bytes1 version,bool shadowAccount,address to,address from,uint256 value,bytes data)[] calls,(bytes executor,bytes unbundler,bool fixedFee,bytes32 salt) attributes)',
];
const mintType = ['address', 'address', 'address', 'uint256', 'bytes'];
const metadataType = ['uint256', 'bytes', 'bytes', 'bytes'];
const coder = AbiCoder.defaultAbiCoder();
const nevm = BigInt(57);
const zkSys = BigInt(5757);
export const interopCenter = '0x000000000000000000000000000000000001000d';
export const assetRouter = '0x0000000000000000000000000000000000010003';
const vault = '0x0000000000000000000000000000000000010004';

function assetId(chain: bigint, token: string) {
  return keccak256(
    coder.encode(['uint256', 'address', 'address'], [chain, vault, token])
  );
}

const sys = assetId(nevm, '0x0000000000000000000000000000000000000001');

// Describe only the direct v33 claim. An unrelated account can pay the L1
// fee, so the beneficiary must come from the nested bridge mint request.
// Matching these bytes does not authenticate a deployment or verify a proof.
export function frameWithdrawalClaim(
  data: string,
  value: bigint
):
  | {
      amount: bigint;
      asset: string;
      native: boolean;
      origin: bigint;
      owner: string;
      recipient: string;
      router: string;
      token: string;
    }
  | undefined {
  if (
    value !== BigInt(0) ||
    !data.startsWith(handler.getFunction('executeBundle')!.selector)
  )
    return;
  try {
    const execution = handler.decodeFunctionData('executeBundle', data);
    const [encoded, inclusion] = execution;
    if (
      inclusion.chainId !== zkSys ||
      inclusion.message.sender.toLowerCase() !== interopCenter ||
      inclusion.message.data !== '0x' ||
      !inclusion.proof.length ||
      handler.encodeFunctionData('executeBundle', execution) !== data
    )
      return;

    const [bundle] = coder.decode(bundleType, encoded);
    const { calls, attributes } = bundle;
    if (
      bundle.version !== '0x01' ||
      bundle.source !== zkSys ||
      bundle.destination !== nevm ||
      bundle.baseAsset !== sys ||
      calls.length !== 1 ||
      attributes.executor !== '0x' ||
      attributes.fixedFee ||
      coder.encode(bundleType, [bundle]) !== encoded
    )
      return;
    const [call] = calls;
    if (
      call.version !== '0x01' ||
      call.shadowAccount ||
      call.to === ZeroAddress ||
      call.from.toLowerCase() !== assetRouter ||
      call.value !== BigInt(0)
    )
      return;
    const deposit = handler.decodeFunctionData('finalizeDeposit', call.data);
    const [source, asset, transfer] = deposit;
    if (
      source !== zkSys ||
      handler.encodeFunctionData('finalizeDeposit', deposit) !== call.data
    )
      return;

    const mint = coder.decode(mintType, transfer);
    const [owner, recipient, token, amount, metadata] = mint;
    if (
      owner === ZeroAddress ||
      recipient === ZeroAddress ||
      token === ZeroAddress ||
      amount === BigInt(0) ||
      coder.encode(mintType, mint) !== transfer ||
      !metadata.startsWith('0x01') ||
      // ERC-7930 v1, EIP-155 chain 5757, address of the withdrawing account.
      attributes.unbundler !==
        '0x0001000002167d14' + owner.slice(2).toLowerCase() ||
      bundle.bundleSalt !==
        solidityPackedKeccak256(
          ['address', 'bytes32'],
          [owner, attributes.salt]
        )
    )
      return;
    // Never take a symbol or decimal precision from site-supplied metadata.
    const encodedFields = dataSlice(metadata, 1);
    const fields = coder.decode(metadataType, encodedFields);
    const [origin] = fields;
    if (
      (origin !== nevm && origin !== zkSys) ||
      coder.encode(metadataType, fields) !== encodedFields ||
      assetId(origin, token) !== asset
    )
      return;
    return {
      owner,
      recipient,
      amount,
      token,
      origin,
      asset,
      native: asset === sys,
      router: call.to,
    };
  } catch {
    return;
  }
}
