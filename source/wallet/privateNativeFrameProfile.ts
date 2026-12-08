import { getAddress } from 'ethers';

import { pairPrivateFrameRpc } from './eip8141PrivateRpc.mjs';
import { preparePrivateWalletFrame } from './privateFrameSigning.ts';
import { privateLoopbackRpc } from './privateLoopbackRpc.ts';
import type {
  PrivateWalletAccount,
  PrivateWalletHost,
} from './privateZksysProfile.ts';

const schema = 'private-native-frame-v1';
export function usesNativeFrameNode(manifest: string) {
  try {
    return JSON.parse(manifest)?.schema === schema;
  } catch {
    return false;
  }
}
export function pairNativeFrameNode(
  host: PrivateWalletHost,
  manifest: string,
  port: string
) {
  const pins = JSON.parse(manifest);
  if (
    pins?.schema !== schema ||
    pins.chainId !== '0x7a69' ||
    typeof pins.genesisBlockHash !== 'string'
  )
    throw Error(
      'Enter the private frame descriptor and its approved genesis block hash.'
    );
  return pairPrivateFrameRpc(
    privateLoopbackRpc(host, port),
    pins.genesisBlockHash
  );
}
function integer(text: string) {
  if (
    !/^(0|[1-9][0-9]{0,77})$/.test(text) ||
    BigInt(text) >= BigInt(1) << BigInt(256)
  )
    throw Error('Enter a whole number of base units.');
  return BigInt(text);
}
export async function reviewPrivateFramePayment(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  fields: {
    amount: string;
    calldata: string;
    feeCap: string;
    manifest: string;
    port: string;
    recipient: string;
    tip: string;
  }
) {
  const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
  const data = fields.calldata || '0x';
  if (!/^0x(?:[a-f0-9]{2})*$/i.test(data))
    throw Error('Enter complete hex bytes for the application call.');
  const prepared = await preparePrivateWalletFrame(host, account, rpc, {
    action: {
      kind: 'execute',
      target: getAddress(fields.recipient),
      value: integer(fields.amount),
      data,
    },
    fees: { maxFee: integer(fields.feeCap), tip: integer(fields.tip) },
    limits: {
      deploy: { execution: BigInt(64000), state: BigInt(300000) },
      proof: { execution: BigInt(250100), state: BigInt(0) },
      verify: { execution: BigInt(65536), state: BigInt(0) },
      rotate: { execution: BigInt(64000), state: BigInt(100000) },
      send: { execution: BigInt(120000), state: BigInt(250000) },
    },
  });
  const review = prepared.review;
  return {
    kind: 'native-frame' as const,
    summary: {
      genesis: rpc.genesis,
      sender: review.sender,
      recipient: review.action.target,
      amount: review.action.value.toString(),
      calldata: review.action.data,
      totalFeeCap: review.maxFee.toString(),
      priorityFeePerGas: review.tip.toString(),
      nonce: review.nonce.toString(),
      rotation: review.rotation.toString(),
      successor: review.nextOwner,
      executionAndStateGas: review.gasBudgets
        .map((frame) => frame.executionGas + '/' + frame.stateGas)
        .join(', '),
      signingHash: review.signingHash,
    },
    prepared,
  };
}
