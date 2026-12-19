import type { RootState } from 'state/store';

import { CHAIN_IDS } from './evmNetworks';
import { getPqFrameLaunchNetworkMode } from './syscoinNetworkPolicy';

export const GUARDIAN_PORT = 'pali-guardian-v1';

type WalletState = Pick<RootState, 'vault' | 'vaultGlobal'>;

export function canOpenGuardian(state: WalletState) {
  return (
    typeof window !== 'undefined' &&
    window.top === window &&
    window.location.pathname === '/app.html' &&
    !window.location.search &&
    canUseGuardianWallet(state)
  );
}

export function canUseGuardianWallet({ vault, vaultGlobal }: WalletState) {
  if (!vault?.activeAccount || !vaultGlobal) return false;
  const { activeAccount, activeNetwork } = vault;
  const { id, type } = activeAccount;
  const account = vault.accounts?.HDAccount?.[id];
  return (
    !vault.isBitcoinBased &&
    vaultGlobal.activeSlip44 === 60 &&
    activeNetwork?.chainId === CHAIN_IDS.ZKSYS_MAINNET &&
    activeNetwork.slip44 === 60 &&
    getPqFrameLaunchNetworkMode(activeNetwork) === 'zkSYS-frames' &&
    type === 'HDAccount' &&
    Number.isSafeInteger(id) &&
    id >= 0 &&
    id < 0x80000000 &&
    account?.id === id &&
    !!account.address &&
    !!account.xpub &&
    !account.isImported &&
    !account.isSmartAccount &&
    !account.isLedgerWallet &&
    !account.isTrezorWallet &&
    !account.paymentProfile
  );
}

/** A disconnected review must be reopened, never replayed automatically. */
export function openGuardianPort(onDisconnect?: () => void) {
  const port = chrome.runtime.connect({ name: GUARDIAN_PORT });
  let closed = false;
  let id = 0;
  let pending:
    | { reject(error: Error): void; resolve(value: any): void }
    | undefined;
  const unavailable = () => Error('Guardian session ended. Reopen the wallet.');
  const close = () => {
    if (closed) return;
    closed = true;
    pending?.reject(unavailable());
    pending = undefined;
    port.onMessage.removeListener(receive);
    port.onDisconnect.removeListener(disconnected);
    port.disconnect();
  };
  const disconnected = () => {
    close();
    onDisconnect?.();
  };
  const receive = (reply: any) => {
    if (!pending || reply?.id !== id) return disconnected();
    const request = pending;
    pending = undefined;
    if (typeof reply.error === 'string') request.reject(Error(reply.error));
    else if (Object.hasOwn(reply, 'result')) request.resolve(reply.result);
    else {
      request.reject(unavailable());
      disconnected();
    }
  };
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(disconnected);
  return {
    send(command: unknown): Promise<any> {
      return new Promise((resolve, reject) => {
        if (closed) return reject(unavailable());
        if (pending) return reject(Error('Guardian request in progress.'));
        pending = { resolve, reject };
        try {
          port.postMessage({ id: ++id, command });
        } catch {
          disconnected();
        }
      });
    },
    close,
  };
}
