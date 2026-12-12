import type { CompactHistoryCheckpointStore } from './utxoCompactDiscovery.ts';

export const COMPACT_HISTORY_STORAGE_PREFIX = 'pali-sys-payment-history-v1:';

export function extensionCompactHistoryCheckpointStore(
  storage: {
    getItem(key: string): Promise<unknown>;
    setItem(key: string, value: string): Promise<void>;
  },
  walletId: string
): CompactHistoryCheckpointStore {
  const key = (scope: string) =>
    `${COMPACT_HISTORY_STORAGE_PREFIX}${walletId}:${scope}`;
  return {
    walletInstance: walletId,
    async load(scope) {
      const value = await storage.getItem(key(scope));
      return typeof value === 'string' ? value : undefined;
    },
    save: (scope, serialized) => storage.setItem(key(scope), serialized),
  };
}
