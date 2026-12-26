import test from 'node:test';
import { createRpcReadCapabilitiesOwner } from '../../../source/shared/rpcReadCapabilities.ts';
import { checkRpcBatchLimit } from '../../../tests/helpers/rpcBatchLimit.ts';
import { EvmTransferReadRpc } from '../src/custody/evmTransferReadRpc.ts';
import { createNativeNetwork } from '../src/custody/networkContext.ts';

test('keeps the tighter endpoint limit across fresh mobile readers', async () => {
  const owner = createRpcReadCapabilitiesOwner();
  await checkRpcBatchLimit(({ url, chainId }, requests, fetcher) => {
    const network = createNativeNetwork({
      id: 'offline-read', name: 'Offline read', kind: 'evm', chainId: String(chainId),
      slip44: 60, rpcUrl: url, symbol: 'TEST', decimals: 18, testnet: true,
    });
    const reader = new EvmTransferReadRpc(network, {
      fetch: fetcher, capabilities: owner.get(network.registrationHash, network.rpcUrl),
    });
    return reader.smartAccountReadPhase(new AbortController().signal, () => {},
      phase => phase.readMany(requests));
  });
});
