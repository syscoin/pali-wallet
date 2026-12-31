import { toQuantity } from 'ethers';

import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';
import { pairPrivateFrameRpc } from './eip8141PrivateRpc.mjs';
import { normalizeNativeFrameCall } from './nativeFrameCallRequest.mjs';
import {
  preparePrivateFrameReplacement,
  preparePrivateWalletFrame,
  privateWalletFrameAddress,
} from './privateFrameSigning.ts';
import { privateLoopbackRpc } from './privateLoopbackRpc.ts';
import type {
  privateReceiptJournal,
  PrivateReceiptRef,
} from './privateReceiptJournal.ts';
import type {
  PrivateWalletAccount,
  PrivateWalletHost,
} from './privateZksysProfile.ts';

const schema = 'private-native-frame-v1';
export function privateFrameGenesis(manifest: string): string | undefined {
  try {
    const pins = JSON.parse(manifest);
    if (
      pins?.schema === schema &&
      pins.chainId === '0x7a69' &&
      typeof pins.genesisBlockHash === 'string' &&
      /^0x[0-9a-f]{64}$/i.test(pins.genesisBlockHash) &&
      !/^0x0{64}$/i.test(pins.genesisBlockHash)
    )
      return pins.genesisBlockHash.toLowerCase();
  } catch {
    // The settings field also contains partially entered descriptors.
  }
  return undefined;
}
export function pairNativeFrameNode(
  host: PrivateWalletHost,
  manifest: string,
  port: string
) {
  const genesis = privateFrameGenesis(manifest);
  if (!genesis)
    throw Error(
      'Enter the private frame descriptor and its approved genesis block hash.'
    );
  return pairPrivateFrameRpc(privateLoopbackRpc(host, port), genesis);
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
  },
  selectedSender?: string
) {
  host.current();
  const sender = selectedSender ?? (await privateWalletFrameAddress(account));
  host.current();
  return reviewPrivateFrameCall(host, account, {
    request: {
      from: sender,
      to: fields.recipient,
      data: fields.calldata || '0x',
      value: toQuantity(integer(fields.amount)),
    },
    selection: {
      sender,
      chainId: Number(PRIVATE_FRAME_CHAIN_ID),
      genesis: privateFrameGenesis(fields.manifest),
      expiresAt: Date.now() + 10 * 60 * 1000,
    },
    fields,
  });
}

// The selected account, chain, and lifetime are wallet-owned inputs. Only
// request is supplied by an app. This adapter does not register a public
// network, expose a dapp method, or enable alternative funding.
export async function reviewPrivateFrameCall(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  {
    request,
    selection,
    fields,
  }: {
    request: unknown;
    selection: {
      sender: string;
      chainId: number;
      genesis: string | undefined;
      expiresAt: number;
    };
    fields: { manifest: string; port: string; feeCap: string; tip: string };
  }
) {
  const { sender, chainId, genesis, expiresAt } = selection;
  const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
  if (chainId !== Number(PRIVATE_FRAME_CHAIN_ID) || genesis !== rpc.genesis)
    throw Error('Selected Frame network does not match the paired node.');
  const checkRequest = () => {
    if (!Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt)
      throw Error('Frame request expired. Review the payment again.');
  };
  checkRequest();
  const prepared = await preparePrivateWalletFrame(host, account, rpc, {
    action: normalizeNativeFrameCall(request, sender),
    expectedSender: sender,
    checkRequest,
    fees: { maxFee: integer(fields.feeCap), tip: integer(fields.tip) },
    limits: {
      deploy: { execution: BigInt(64000), state: BigInt(300000) },
      proof: { execution: BigInt(250100), state: BigInt(0) },
      verify: { execution: BigInt(65536), state: BigInt(0) },
      rotate: { execution: BigInt(64000), state: BigInt(100000) },
      send: { execution: BigInt(120000), state: BigInt(250000) },
    },
  });
  return {
    kind: 'native-frame' as const,
    intent: prepared.review.intent,
    summary: frameSummary(rpc.genesis, prepared.review),
    prepared,
  };
}

export async function reviewPrivateFrameReplacement(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  fields: { feeCap: string; manifest: string; port: string; tip: string },
  journal: ReturnType<typeof privateReceiptJournal>,
  selected: Pick<PrivateReceiptRef, 'genesis' | 'id'>,
  kind: 'speed-up' | 'cancel'
) {
  const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
  const prepared = await preparePrivateFrameReplacement(
    host,
    account,
    rpc,
    journal,
    selected,
    kind,
    { maxFee: integer(fields.feeCap), tip: integer(fields.tip) }
  );
  const { replacement } = prepared;
  return {
    kind: 'native-frame-replacement' as const,
    intent: prepared.review.intent,
    replacement,
    summary: {
      originalTransaction: replacement.originalId,
      ...(kind === 'cancel' && {
        originalRecipient: replacement.originalAction.target,
        originalAmount: replacement.originalAction.value.toString(),
        originalCalldata: replacement.originalAction.data,
      }),
      previousTotalFeeCap: replacement.previousMaxFee.toString(),
      previousPriorityFeePerGas: replacement.previousTip.toString(),
      ...frameSummary(rpc.genesis, prepared.review),
    },
    prepared,
  };
}

function frameSummary(
  genesis: string,
  review: Awaited<ReturnType<typeof preparePrivateWalletFrame>>['review']
) {
  if ('calls' in review.action)
    throw Error('Private payments require one reviewed call.');
  return {
    genesis,
    sender: review.sender,
    recipient: review.action.target,
    amount: review.action.value.toString(),
    calldata: review.action.data,
    signatureBytes: review.signatureBytes.toString(),
    totalFeeCap: review.maxFee.toString(),
    expectedFeeAsset: review.expectedFeeAsset,
    priorityFeePerGas: review.tip.toString(),
    nonce: review.nonce.toString(),
    rotation: review.rotation.toString(),
    successor: review.nextOwner,
    executionAndStateGas: review.gasBudgets
      .map((frame) => frame.executionGas + '/' + frame.stateGas)
      .join(', '),
    signingHash: review.signingHash,
  };
}
