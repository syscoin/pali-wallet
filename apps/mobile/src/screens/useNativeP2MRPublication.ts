import { useCallback, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { p2mrAddressChain } from '../../../../source/shared/p2mrPublication';
import { useP2MRAddressPublication } from '../../../../source/shared/useP2MRAddressPublication';
import type { NativeAccountView } from '../custody/accounts';

export function useNativeP2MRPublication(address: string | undefined, scope: string, read: NativeAccountView['getP2MRPaymentActive'], chainId?: number) {
  const chain = p2mrAddressChain(address, chainId);
  const subscribe = useCallback((notify: () => void) => {
    if (!chain) return () => {};
    const subscription = AppState.addEventListener('change', notify);
    return () => subscription.remove();
  }, [chain]);
  const appState = useSyncExternalStore(subscribe, () => AppState?.currentState);
  const approval = useP2MRAddressPublication(chain ? JSON.stringify([address, scope, appState]) : undefined,
    async signal => AppState.currentState === 'active' && await read?.(signal, address) === true && AppState.currentState === 'active');
  const canShow = (candidate: string | undefined) => {
    const candidateChain = p2mrAddressChain(candidate, chainId);
    return !candidateChain || candidateChain === chain && approval.active;
  };
  return { canShow, check: approval.check };
}
