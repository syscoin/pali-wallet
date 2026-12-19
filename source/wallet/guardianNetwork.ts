import {
  JsonRpcReadClient,
  type RpcReadRequest,
} from '@sidhujag/sysweb3-keyring/cjs/rpc-read-client.js';
import {
  captureRpcRequests,
  isReadOnlyRpcMethod,
  readJsonRpcResponse,
} from '@sidhujag/sysweb3-keyring/cjs/rpc-transport.js';

import { guardianNetworkConfig } from '../shared/guardianNetworkConfig.ts';

export function guardianNetwork() {
  const config = guardianNetworkConfig();
  if (!config) return;
  return frameNetworkTransport(config.genesis, config.url);
}

export function frameNetworkTransport(
  genesis: string,
  url: string,
  fetcher?: (endpoint: string, init: RequestInit) => Promise<Response>
) {
  const timeoutMs = 20_000;
  const client = new JsonRpcReadClient(url, {
    fetch: fetcher,
    requestInit: { credentials: 'omit', redirect: 'error', cache: 'no-store' },
    timeoutMs,
    recoverResponse: false,
  });
  let pending: ReturnType<typeof batch> | undefined;
  function batch() {
    const inputs: RpcReadRequest[] = [];
    // A later canonical check must start its own request even while this one is in flight.
    const results = Promise.resolve().then(() => {
      pending = undefined;
      return client.readMany(inputs);
    });
    return { inputs, results };
  }
  let seq = 0;
  return {
    genesis,
    async request(method: string, params: unknown[]) {
      if (isReadOnlyRpcMethod(method)) {
        const snapshot = captureRpcRequests([{ method, params }]);
        const group = (pending ??= batch());
        const index = group.inputs.push(...snapshot) - 1;
        const result = (await group.results)[index];
        if (result?.status === 'fulfilled') return result.value;
        throw Error('Could not verify the Frame network response.');
      }
      const id = ++seq;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const response = await (fetcher ?? fetch)(url, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: abort.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        if (response.ok) {
          const body = (await readJsonRpcResponse(
            response,
            65536,
            abort.signal
          )) as {
            error?: unknown;
            id: number;
            jsonrpc: string;
            result?: unknown;
          };
          if (
            body?.id === id &&
            body.jsonrpc === '2.0' &&
            !body.error &&
            Object.prototype.hasOwnProperty.call(body, 'result')
          )
            return body.result;
        }
        throw Error('Could not verify the Frame network response.');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
