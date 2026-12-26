import { getAddress } from 'ethers/address';
import { keccak256 } from 'ethers/crypto';
import { toUtf8Bytes } from 'ethers/utils';
import { activityNotificationScopeKey, decodeActivityNotificationBaseline, type ActivityNotificationBaseline, type ActivityNotificationScope } from '../../../../source/shared/activityNotifications.ts';
import { p2mrPaymentNetwork } from '../../../../source/shared/p2mrPaymentAddress.ts';
import { createOwnedUtxoBlockbookRead } from '../../../../source/wallet/utxoBlockbookReads.ts';
import { createCompactHistoryCache, type CompactHistoryCheckpointStore } from '../../../../source/wallet/utxoCompactDiscovery.ts';
import { nativePaymentWatchStore } from '../custody/nativeCompactStore.ts';
import { paymentSuccessorWatch } from '../custody/paymentSuccessorWatch.ts';
import { createRpcReadCapabilitiesOwner } from '../../../../source/shared/rpcReadCapabilities.ts';
import { matchesUtxoHistoryAccount } from '../core/utxoIdentifier.ts';
import { ActivityExplorerReader } from '../activity/explorerReader.ts';
import { createActivityReadScope } from '../activity/types.ts';
import { createUtxoActivityReader } from '../core/utxoActivity.ts';
import { normalizeUtxoAddress } from '../core/utxoAddresses.ts';
import { projectUtxoRegistration, type UtxoRegistration } from '../core/utxoNetworks.ts';
import { EvmTransferReadRpc } from '../custody/evmTransferReadRpc.ts';
import { snapshotNativeNetwork, type NativeNetworkRegistration } from '../custody/networkContext.ts';
import { walletFetch } from '../platform/http';
import { NOTIFICATION_LIMITS } from './coordinator.ts';
import type { NativeNotificationScope } from './types.ts';

export function isEvmScope(scope: NativeNotificationScope): scope is NativeNotificationScope & { network: NativeNetworkRegistration } {
  return 'kind' in scope.network && scope.network.kind === 'evm';
}
export function normalizeNotificationScope(input: NativeNotificationScope): NativeNotificationScope {
  if (!input || typeof input !== 'object' || typeof input.id !== 'string' || !/^[a-zA-Z0-9:_-]{1,160}$/.test(input.id) ||
      typeof input.accountId !== 'string' || !/^[a-zA-Z0-9:_-]{1,128}$/.test(input.accountId) ||
      typeof input.accountType !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(input.accountType) ||
      typeof input.accountAddress !== 'string' || (input.guardian !== undefined && typeof input.guardian !== 'boolean')) throw new Error('Invalid alert account');
  const base = { id: input.id, accountId: input.accountId, accountType: input.accountType };
  const { paymentWatchPages } = input;
  if (isEvmScope(input)) {
    if (input.identifier !== undefined || input.isAccount !== undefined || paymentWatchPages !== undefined) throw new Error('Invalid EVM alert account');
    return Object.freeze({ ...base, accountAddress: getAddress(input.accountAddress), network: snapshotNativeNetwork(input.network), guardian: input.guardian === true });
  }
  const network = projectUtxoRegistration(input.network);
  const accountAddress = normalizeUtxoAddress(input.accountAddress, network);
  if (input.guardian === true || typeof input.isAccount !== 'boolean' || typeof input.identifier !== 'string' ||
      (paymentWatchPages !== undefined && (!input.isAccount || !Array.isArray(paymentWatchPages)))) throw new Error('Invalid UTXO alert account');
  if (input.isAccount ? !matchesUtxoHistoryAccount(input.identifier, network, accountAddress, paymentWatchPages)
    : normalizeUtxoAddress(input.identifier, network) !== accountAddress) throw new Error('Changed UTXO alert account');
  const { id, chainId, slip44, backendChain, endpoint, name, explorer } = network;
  return Object.freeze({ ...base, accountAddress, network: { id, chainId, slip44, backendChain, endpoint, name, explorer }, identifier: input.identifier, isAccount: input.isAccount,
    ...(paymentWatchPages?.length && { paymentWatchPages: Object.freeze([...paymentWatchPages]) }) });
}
export function notificationFactScope(scope: NativeNotificationScope): ActivityNotificationScope {
  return { accountId: scope.accountId, accountType: scope.accountType, accountAddress: scope.accountAddress,
    chainId: String(scope.network.chainId), networkType: isEvmScope(scope) ? 'evm' : 'utxo',
    networkKey: isEvmScope(scope) ? scope.network.registrationHash : keccak256(toUtf8Bytes(JSON.stringify(scope.network))) };
}
/** Reuses the wallet's existing bounded explorer, Blockbook and guardian RPC readers. */
export function createNotificationReader(watchStore = nativePaymentWatchStore) {
  // Each enrollment must retain its cursor until the next polling rotation.
  const compactHistoryCache = createCompactHistoryCache(NOTIFICATION_LIMITS.scopes);
  const capabilities = createRpcReadCapabilitiesOwner();
  const explorer = new ActivityExplorerReader(walletFetch);
  const utxo = createUtxoActivityReader({ fetch: walletFetch, timeoutMs: 10000 });
  return async (scope: NativeNotificationScope, previous: ActivityNotificationBaseline | null, signal: AbortSignal, guard: () => void, compactHistoryCheckpoint?: CompactHistoryCheckpointStore) => {
    guard();
    if (!isEvmScope(scope)) {
      const network = projectUtxoRegistration(scope.network as UtxoRegistration);
      const page = await utxo.readPage({ context: { accountId: scope.accountId, networkId: network.id, address: scope.accountAddress, generation: 0 },
        registration: network, identifier: scope.identifier!, isAccount: scope.isAccount!, paymentWatchPages: scope.paymentWatchPages, assertCurrent: guard,
        async readPaymentSuccessorAddresses(request, check) {
          const paymentNetwork = p2mrPaymentNetwork(network);
          if (paymentNetwork !== 'mainnet' && paymentNetwork !== 'testnet') return [];
          const xpub = scope.identifier!;
          const watch = paymentSuccessorWatch(watchStore, network.genesisHash, xpub, network.addressNetwork.bech32, 'notifications');
          const owned = createOwnedUtxoBlockbookRead({ kind: 'wallet', url: network.endpoint, xpub, address: scope.accountAddress,
            paymentNetwork, compactHistoryCache, compactHistoryCheckpoint }, request, check, (url, init) => {
              if (typeof url !== 'string' || !init) throw new Error('Invalid native Blockbook request');
              return walletFetch(url, init);
            });
          return watch.addresses(owned, scope.paymentWatchPages, check);
        } }, { page: 1 }, signal);
      guard();
      return { transactions: page.rows, historyReadSucceeded: true };
    }
    const key = keccak256(toUtf8Bytes(activityNotificationScopeKey(notificationFactScope(scope))));
    const historyScope = createActivityReadScope(key, scope.accountAddress, scope.network);
    const history = historyScope.apiUrl ? Promise.allSettled([
      explorer.page(historyScope, 'txlist', 1, signal, guard),
      explorer.page(historyScope, 'tokentx', 1, signal, guard),
    ]).then((pages) => ({
      transactions: pages.flatMap(page => page.status === 'fulfilled' ? page.value.map(row => row.indexed) : []),
      historyReadSucceeded: pages.some(page => page.status === 'fulfilled'),
      historyReadComplete: pages.every(page => page.status === 'fulfilled'),
    })) : Promise.resolve({ transactions: [], historyReadSucceeded: false, historyReadComplete: false });
    // This class is the existing read-only endpoint adapter; no authority, vault or signer is constructed.
    const reader = scope.guardian ? new EvmTransferReadRpc(scope.network, {
      fetch: walletFetch, timeoutMs: 10000,
      capabilities: capabilities.get(scope.network.registrationHash, scope.network.rpcUrl),
    }) : null;
    const operationId = previous?.guardian?.trackedOperationId;
    const guardian = reader ? (operationId ? reader.readGuardianRecoveryOperation(scope.accountAddress, operationId, signal, guard)
      : reader.readGuardianRecoveryStatus(scope.accountAddress, signal, guard)) : Promise.resolve(null);
    const [historyResult, guardianResult] = await Promise.allSettled([history, guardian]);
    guard();
    const guardianValue = guardianResult.status === 'fulfilled' ? guardianResult.value : null;
    const guardianObservation = guardianValue?.status === 'observed' ? guardianValue.observation : undefined;
    const observedHistory = historyResult.status === 'fulfilled' ? historyResult.value
      : { transactions: [], historyReadSucceeded: false, historyReadComplete: false };
    const initialized = decodeActivityNotificationBaseline(previous, notificationFactScope(scope))?.historyInitialized === true;
    if ((!observedHistory.historyReadSucceeded || (!observedHistory.historyReadComplete && !initialized)) && !guardianObservation)
      throw new Error('Alert observations unavailable');
    return { ...observedHistory,
      ...(guardianObservation ? { guardianObservation } : {}) };
  };
}
