import { isNevmPayment, type NevmPayment } from '../../../shared/nevmPayment';
import { canUseNevmWallet } from '../../../shared/nevmWalletPort';
import { isLegacyEvmWalletKey } from '../../../wallet/legacyEvmWalletKey';
import {
  openNevmFrameReview,
  openNevmWalletReview,
} from '../../../wallet/nevmFrameService';
import { runShrincsPaymentJob } from '../../../wallet/regtestShrincsPayment';
import store from 'state/store';

import type { GuardianWallet } from './guardianWallet';

export function prepareFrame(
  options: Omit<Parameters<typeof openNevmFrameReview>[0], 'run'>
) {
  return openNevmFrameReview({ ...options, run: runShrincsPaymentJob });
}

export async function openWalletPayment(
  host: GuardianWallet,
  password: string,
  payment: NevmPayment,
  assertDocument: () => void,
  checkDocument: () => Promise<void>
) {
  const initial = store.getState();
  if (!canUseNevmWallet(initial) || !isNevmPayment(payment)) throw Error();
  const { activeAccount, activeNetwork } = initial.vault;
  const index = activeAccount.id;
  const { address, xpub } = initial.vault.accounts.HDAccount[index];
  const { keyring, assertCurrent } = host.capture();
  function current() {
    assertDocument();
    assertCurrent();
    const state = store.getState();
    const selected = state.vault.accounts.HDAccount?.[index];
    if (
      !keyring.isUnlocked() ||
      !canUseNevmWallet(state) ||
      state.vault.activeNetwork !== activeNetwork ||
      state.vault.activeAccount !== activeAccount ||
      !isLegacyEvmWalletKey('HDAccount', selected) ||
      selected.id !== index ||
      selected.address !== address ||
      selected.xpub !== xpub
    )
      throw Error();
  }
  current();
  const phrase = await host.getSeed(password);
  current();
  if (!keyring.isSeedValid(phrase)) throw Error();
  let attempted: string | undefined;
  const review = await openNevmWalletReview({
    onBroadcast(id) {
      attempted = id;
    },
    phrase,
    index,
    address,
    network: activeNetwork,
    payment,
    run: runShrincsPaymentJob,
    current,
    checkDocument,
  });
  let claimed = false;
  return {
    close: review.close,
    view: () => review.view,
    async act(command: { kind: string }) {
      if (
        claimed ||
        review.view.infoOnly ||
        command.kind !== 'confirm-frame' ||
        Object.keys(command).length !== 1
      )
        throw Error();
      claimed = true;
      current();
      try {
        return { hash: await review.confirm() };
      } catch {
        // A lost RPC reply may follow acceptance. Show the locally computed
        // transaction ID instead of offering a second submission.
        if (attempted) return { hash: attempted, uncertain: true };
        return { unsent: true };
      } finally {
        review.close();
      }
    },
  };
}
