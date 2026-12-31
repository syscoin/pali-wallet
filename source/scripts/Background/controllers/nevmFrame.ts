import { nevmFrameNetwork } from '../../../shared/nevmFrameNetwork';
import { isNevmPayment, type NevmPayment } from '../../../shared/nevmPayment';
import { canUseNevmWallet } from '../../../shared/nevmWalletPort';
import { getFrameBatchStatus } from '../../../wallet/frameBatchStatus';
import { openWeb3FrameMessage } from '../../../wallet/frameMessageService';
import { openFrameSite } from '../../../wallet/frameSiteService';
import {
  frameOwnerSlots,
  guardianHdSlots,
} from '../../../wallet/guardianOrigin';
import { isLegacyEvmWalletKey } from '../../../wallet/legacyEvmWalletKey';
import {
  openNevmWalletReview,
  readNevmWalletHistory,
  type NevmHistoryJournal,
} from '../../../wallet/nevmFrameService';
import { runShrincsPaymentJob } from '../../../wallet/regtestShrincsPayment';
import { extensionUtxoCompactSuccessorStore } from '../../../wallet/utxoCompactSuccessorDb';
import store from 'state/store';
import { walletPersistenceMutex } from 'utils/asyncMutex';

import type { GuardianWallet } from './guardianWallet';

export { frameBatchEligible } from '../../../wallet/frameBatchEligibility';

async function ownerSlots(
  host: GuardianWallet,
  phrase: string,
  current: () => void,
  guardianIndex?: number
) {
  const vault = await host.localVaultId?.(current);
  current();
  if (!vault) return;
  try {
    const factory = globalThis.indexedDB;
    if (factory) {
      const storage = extensionUtxoCompactSuccessorStore(factory);
      return guardianIndex === undefined
        ? { slotsFor: frameOwnerSlots(storage, vault, phrase, current) }
        : {
            guardianSlots: guardianHdSlots(
              storage,
              vault,
              phrase,
              current
            )(guardianIndex),
          };
    }
  } catch {
    // A browser storage policy can deny even reading the IndexedDB getter.
    current();
  }
}

export function prepareMessage(
  options: Omit<Parameters<typeof openWeb3FrameMessage>[0], 'run'>
) {
  return openWeb3FrameMessage({ ...options, run: runShrincsPaymentJob });
}

const journal: NevmHistoryJournal = {
  crypto: globalThis.crypto,
  read: async (key) => (await chrome.storage.local.get(key))[key] ?? null,
  write: (key, value) => chrome.storage.local.set({ [key]: value }),
  // Forget Wallet must snapshot and delete only after any pending write has settled.
  lock: async (key, task) =>
    await navigator.locks.request(key, () =>
      walletPersistenceMutex.runExclusive(task)
    ),
};

export function readBatchStatus(
  options: Omit<Parameters<typeof getFrameBatchStatus>[0], 'journal' | 'fetch'>
) {
  return getFrameBatchStatus({ ...options, journal });
}

export async function prepareSite(
  access: GuardianWallet,
  options: Omit<Parameters<typeof openFrameSite>[0], 'run' | 'transaction'>,
  transaction?: Omit<
    NonNullable<Parameters<typeof openFrameSite>[0]['transaction']>,
    'journal' | 'slotsFor' | 'guardianSlots'
  >
) {
  const slots =
    transaction &&
    (transaction.method === 'wallet_sendCalls' ||
      nevmFrameNetwork(options.network, options.origin))
      ? await ownerSlots(
          access,
          options.phrase,
          options.current,
          Number(options.network.chainId) === 5757 ? options.index : undefined
        )
      : undefined;
  return openFrameSite({
    ...options,
    run: runShrincsPaymentJob,
    transaction: transaction && { ...transaction, journal, ...slots },
  });
}

async function unlockWallet(
  host: GuardianWallet,
  password: string,
  assertDocument: () => void,
  checkDocument: () => Promise<void>
) {
  const initial = store.getState();
  if (!canUseNevmWallet(initial)) throw Error();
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
  return {
    phrase,
    index,
    address,
    network: activeNetwork,
    current,
    checkDocument,
    journal,
  };
}

export async function readWalletHistory(
  host: GuardianWallet,
  password: string,
  assertDocument: () => void,
  checkDocument: () => Promise<void>
) {
  const owner = await unlockWallet(
    host,
    password,
    assertDocument,
    checkDocument
  );
  const items = await readNevmWalletHistory(owner);
  await checkDocument();
  owner.current();
  return items;
}

export async function openWalletPayment(
  host: GuardianWallet,
  password: string,
  payment: NevmPayment,
  assertDocument: () => void,
  checkDocument: () => Promise<void>
) {
  if (!isNevmPayment(payment)) throw Error();
  const owner = await unlockWallet(
    host,
    password,
    assertDocument,
    checkDocument
  );
  const { current } = owner;
  let attempted: string | undefined;
  const review = await openNevmWalletReview({
    ...owner,
    ...(await ownerSlots(host, owner.phrase, current)),
    onBroadcast(id) {
      attempted = id;
    },
    payment,
    run: runShrincsPaymentJob,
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
