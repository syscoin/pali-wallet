import { sentryOwnerSlots } from '../../../../source/wallet/sentryOwnerSlots.ts';
import { nativeCompactStore } from './nativeCompactStore.ts';

export function nativeSentryOwnerSlots() {
  return sentryOwnerSlots(nativeCompactStore(''));
}
