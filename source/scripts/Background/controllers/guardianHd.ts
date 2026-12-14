import { canUseGuardianWallet } from '../../../shared/guardianPort';
import { createGuardianFlow } from '../../../wallet/guardianFlow.mjs';
import { guardianHdAccess } from '../../../wallet/guardianHd.mjs';
import { guardianNetwork } from '../../../wallet/guardianNetwork';
import { guardianHdSlots } from '../../../wallet/guardianOrigin';
import { isLegacyEvmWalletKey } from '../../../wallet/legacyEvmWalletKey';
import { privateReceiptJournal } from '../../../wallet/privateReceiptJournal';
import { runShrincsPaymentJob } from '../../../wallet/regtestShrincsPayment';
import { extensionUtxoCompactSuccessorStore } from '../../../wallet/utxoCompactSuccessorDb';
import store from 'state/store';

import type { GuardianWallet } from './guardianWallet';
import type {
  GuardianAccess,
  GuardianHdOptions,
} from '../../../wallet/guardianHdAccess';

function scope(host: GuardianWallet, assertDocumentCurrent: () => void) {
  assertDocumentCurrent();
  const { keyring, assertCurrent } = host.capture();
  const { activeAccount, activeNetwork, accounts } = store.getState().vault;
  const index = activeAccount.id;
  const selected = Object.entries(accounts.HDAccount).flatMap(([id, key]) =>
    Number.isSafeInteger(key.id) &&
    key.id >= 0 &&
    key.id < 0x80000000 &&
    id === String(key.id) &&
    isLegacyEvmWalletKey('HDAccount', key)
      ? [
          {
            index: key.id,
            label: key.label,
            address: key.address,
            xpub: key.xpub,
          },
        ]
      : []
  );
  if (!selected.some((a) => a.index === index))
    throw Error('Select a software HD account.');
  function current() {
    assertDocumentCurrent();
    assertCurrent();
    const state = store.getState();
    const { vault } = state;
    if (
      !keyring.isUnlocked() ||
      vault.activeAccount !== activeAccount ||
      activeAccount.id !== index ||
      vault.activeNetwork !== activeNetwork ||
      !canUseGuardianWallet(state) ||
      selected.some((a) => {
        const key = vault.accounts.HDAccount[a.index];
        return (
          !key ||
          key.id !== a.index ||
          key.address !== a.address ||
          key.xpub !== a.xpub ||
          !isLegacyEvmWalletKey('HDAccount', key)
        );
      })
    )
      throw Error('Guardian wallet selection changed.');
  }
  current();
  return { current, keyring, index, selected };
}

export async function openGuardianHd(
  host: GuardianWallet,
  password: string,
  assertDocumentCurrent: () => void
): Promise<GuardianAccess> {
  const { current, keyring, index, selected } = scope(
    host,
    assertDocumentCurrent
  );
  const phrase = await host.getSeed(password);
  current();
  if (keyring.isSeedValid(phrase) !== true)
    throw Error('Select a recovery phrase wallet.');
  const vault = await host.localVaultId?.(current);
  current();
  const options: GuardianHdOptions = {
    phrase,
    index,
    current,
    crypto: globalThis.crypto,
    accounts: selected.map(({ index: id, label, address }) => ({
      index: id,
      label,
      address,
    })),
    // Runtime-wide worker messages would deliver signing inputs to other documents.
    run: runShrincsPaymentJob,
    slotsFor: guardianHdSlots(
      globalThis.indexedDB &&
        extensionUtxoCompactSuccessorStore(globalThis.indexedDB),
      vault,
      phrase,
      current
    ),
  };
  const access = await guardianHdAccess(options);
  try {
    current();
    return access;
  } catch (error) {
    access.close();
    throw error;
  }
}

export async function openGuardianFlow(
  host: GuardianWallet,
  password: string,
  current: () => void
) {
  const transport = guardianNetwork();
  if (!transport) throw Error('Guardian is unavailable.');
  const { guardianVault } = privateReceiptJournal(
    async () => [],
    (key, value) => chrome.storage.local.set({ [key]: value }),
    async (key) => (await chrome.storage.local.get(key))[key] ?? null,
    async (key, task) => await navigator.locks.request(key, task)
  );
  const access = await openGuardianHd(host, password, current);
  try {
    return await createGuardianFlow(access, { guardianVault }, transport);
  } catch (error) {
    access.close();
    throw error;
  }
}
