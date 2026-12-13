import type { UtxoCompactStore } from '../../../../source/wallet/utxoCompactSuccessor.ts';

type CompactSlotModule = {
  readCompactSlot(key: string): Promise<string | null>;
  compareCompactSlot(
    key: string,
    previous: string | null,
    next: string
  ): Promise<boolean>;
};

export const nativePaymentWatchStore = nativeCompactStore('sys-payment-watch-v1.');

export function nativeCompactStore(namespace: string): UtxoCompactStore {
  return {
    async update(key, decide) {
      const id = namespace + key;
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- Browser type checks must not load React Native globals.
      const { requireNativeModule } = require('expo-modules-core') as {
        requireNativeModule(name: 'PaliSentryCrypto'): CompactSlotModule;
      };
      const native = requireNativeModule('PaliSentryCrypto');
      for (let attempt = 0; attempt < 8; attempt++) {
        const old = await native.readCompactSlot(id);
        const next = decide(old ?? undefined);
        if (next === undefined) return false;
        if (await native.compareCompactSlot(id, old, next)) return true;
      }
      throw new Error('Concurrent compact slot storage update');
    },
  };
}
