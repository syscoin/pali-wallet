import { EthereumRpcErrorHandler } from '../helpers/errors/errorClassesHandlers.ts';
import { errorCodes } from '../helpers/errors/errorConstants.ts';
import {
  assertJsonWorkBudget,
  DAPP_REQUEST_LIMITS,
} from '../utils/requestPayloadBudget.ts';
import {
  MAX_FRAME_BATCH_CALLS,
  MAX_FRAME_BATCH_DATA_BYTES,
} from '../wallet/nativeFrameCallRequest.mjs';

import { normalizeDappCallsRequest } from './dappCalls.ts';
import { supportsFrameCandidates } from './evmNetworks.ts';
import { frameSiteCall } from './frameSite.ts';
import type { NevmFrameNetwork } from './nevmFrameNetwork.ts';

const invalid = (message: string) =>
  new EthereumRpcErrorHandler(errorCodes.rpc.invalidParams, message);

// A batch must satisfy every single-call restriction and cannot opt into
// the dedicated bridge signer.
export function normalizeFrameBatch(
  params: readonly unknown[],
  chainId: number,
  sender: string,
  site?: { network: NevmFrameNetwork; origin: string }
) {
  assertJsonWorkBudget(params, DAPP_REQUEST_LIMITS.batchBytes);
  if (!Array.isArray(params) || params.length !== 1)
    throw invalid('Expected one Frame calls request.');
  const batch = normalizeDappCallsRequest(params[0]);
  if (batch.version === '2.0.0' && batch.chainId === undefined)
    throw invalid('Expected the Frame chainId.');
  if (
    !supportsFrameCandidates(chainId) ||
    (batch.chainId !== undefined && BigInt(batch.chainId) !== BigInt(chainId))
  )
    throw new EthereumRpcErrorHandler(5710, 'Unsupported Frame chainId.');
  if (
    !/^0x[0-9a-f]{40}$/i.test(sender) ||
    (batch.from !== undefined &&
      batch.from.toLowerCase() !== sender.toLowerCase())
  )
    throw new EthereumRpcErrorHandler(
      errorCodes.provider.unauthorized,
      'Use the selected Frame account for all calls.'
    );
  if (batch.calls.length > MAX_FRAME_BATCH_CALLS)
    throw new EthereumRpcErrorHandler(
      5740,
      `A Frame batch supports up to ${MAX_FRAME_BATCH_CALLS} calls.`
    );
  let bytes = 0;
  let value = BigInt(0);
  const requests = batch.calls.map(({ to, data, value: amount }) => {
    // Report even an oversized individual call as a bundle limit, before
    // applying the single-call checks for the dedicated bridge route.
    bytes += (data.length - 2) / 2;
    value += BigInt(amount);
    if (bytes > MAX_FRAME_BATCH_DATA_BYTES || value >= BigInt(1) << BigInt(256))
      throw new EthereumRpcErrorHandler(
        5740,
        'Frame batch exceeds the data or value limit.'
      );
    let call: ReturnType<typeof frameSiteCall>;
    try {
      call = frameSiteCall(
        [{ from: sender, to, data, value: amount }],
        chainId,
        sender,
        site
      );
    } catch {
      throw invalid('Invalid Frame application call.');
    }
    if (call.bridge) throw invalid('Submit the bridge transaction separately.');
    return call.request;
  });
  return Object.freeze({
    requests: Object.freeze(requests),
    version: batch.version,
    id: batch.id,
  });
}
