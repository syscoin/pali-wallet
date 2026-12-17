import AsyncStorage from '@react-native-async-storage/async-storage';
import { NEVM_HISTORY_PREFIX } from '../../../../source/shared/nevmHistoryKey.ts';
import type { NevmHistoryJournal } from '../../../../source/wallet/nevmFrameService.ts';
import { localPaymentLock } from '../../../../source/wallet/privateReceiptJournal.ts';

// Removal covers every account. Share one queue across controller lifetimes
// so even a first, not-yet-enumerable write drains before the cleanup scan.
const lock = localPaymentLock();
export const nativeNevmHistoryStore: Omit<NevmHistoryJournal, 'crypto'> = Object.freeze({
  lock: <T>(_slot: string, task: () => Promise<T>) => lock(NEVM_HISTORY_PREFIX, task),
  read: (key: string) => AsyncStorage.getItem(key),
  write: (key: string, value: string) => AsyncStorage.setItem(key, value),
});

export function clearNativeNevmHistory(): Promise<void> {
  return lock(NEVM_HISTORY_PREFIX, async () => {
    const stored = async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(NEVM_HISTORY_PREFIX));
    const keys = await stored();
    if (!keys.length) return;
    await AsyncStorage.multiRemove(keys);
    if ((await stored()).length) throw Error('Could not clear Frame payment history.');
  });
}
