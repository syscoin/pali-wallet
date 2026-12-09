import React from 'react';
import { useTranslation } from 'react-i18next';

import { runBackgroundPaymentWorker } from '../../utils/sentry/backgroundPaymentWorker';
import { createFreshPrivateSigner } from '../../wallet/privateFreshClient';
import { privateFrameSlots } from '../../wallet/privateFrameSlots';
import { privateReceiptJournal } from '../../wallet/privateReceiptJournal';
import {
  privateLabels,
  frameReplacementLabels,
  usePrivateZksysProfile,
  type PrivateFields,
} from '../../wallet/usePrivateZksysProfile';
const storeKey = 'privateZksysEncryptedAccount.v1';
const read = async (k: string) =>
  (await chrome.storage.local.get(k))[k] as string | undefined;
// Browser-session memory, shared by every extension page. Never trust disk
// snapshots or synced wallet data to establish unused one-time indexes.
const frameSlotKey = storeKey + '.session-frame-slots';
const frameSlots = privateFrameSlots({
  read: async () =>
    (await chrome.storage.session.get(frameSlotKey))[frameSlotKey] ?? null,
  write: (value) => chrome.storage.session.set({ [frameSlotKey]: value }),
  lock: async (task) => await navigator.locks.request(frameSlotKey, task),
});
const storage = {
  frameSlots,
  legacy: () => read(storeKey + '.lastId'),
  read: () => read(storeKey),
  ...privateReceiptJournal(
    async () => Object.keys(localStorage),
    async (key, value) => {
      localStorage.setItem(key, value);
    },
    async (key) => localStorage.getItem(key),
    async (key, task) => await navigator.locks.request(key, task)
  ),
  async save(value: string, locallyGenerated = false) {
    await navigator.locks.request(storeKey, async () => {
      const prev = await read(storeKey);
      if (prev && prev !== value)
        throw Error('Another private profile is already enrolled.');
      if (!prev) {
        await chrome.storage.local.set({ [storeKey]: value });
        if (locallyGenerated) await frameSlots.save(value, true);
      }
    });
  },
};
const ports = async () => ({
  crypto: window.crypto,
  createFresh: createFreshPrivateSigner,
  fetch: window.fetch.bind(window),
  run: runBackgroundPaymentWorker,
});
const onLock = (fn: () => void) => {
  const hide = () => {
    if (document.hidden) fn();
  };
  document.addEventListener('visibilitychange', hide);
  return () => document.removeEventListener('visibilitychange', hide);
};
export default function PrivateZksysProfile({
  onBack,
}: {
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const s = usePrivateZksysProfile(ports, onLock, storage);
  const field = (key: keyof PrivateFields) => (
    <label key={key} className="block my-2">
      {privateLabels[key]}
      <input
        className="block text-black w-full"
        value={s.fields[key]}
        autoComplete="off"
        spellCheck={false}
        type={['key', 'password'].includes(key) ? 'password' : 'text'}
        onChange={(e) => s.set(key, e.target.value)}
        disabled={s.busy}
      />
    </label>
  );
  const action = (title: string, click: () => void) => (
    <button
      type="button"
      className="rounded border p-2 my-1 mr-1"
      disabled={s.busy}
      onClick={click}
    >
      {title}
    </button>
  );
  return (
    <section className="w-full break-all text-white">
      <h2>{t('privatePayment.title')}</h2>
      {!s.account ? (
        <>
          {field('password')}
          {field('backup')}
          {action('Create private account', () => void s.unlock(true))}
          {action('Unlock backup', () => void s.unlock(false))}
        </>
      ) : (
        <>
          {s.canShowEnrollment &&
            action('Show legacy enrollment address', s.showLegacyEnrollment)}
          {s.enrollmentSender && (
            <p>Legacy enrollment address {s.enrollmentSender}</p>
          )}
          {s.sender && (
            <p>{t('privatePayment.sender', { sender: s.sender })}</p>
          )}
          <details>
            <summary>{t('privatePayment.backup')}</summary>
            <output>{s.account.backup}</output>
          </details>
          {s.review ? (
            <>
              <h3>
                {s.reviewedReplacement
                  ? frameReplacementLabels[s.reviewedReplacement.kind].review
                  : t('privatePayment.review')}
              </h3>
              {s.reviewedReplacement && (
                <p>
                  {
                    frameReplacementLabels[s.reviewedReplacement.kind]
                      .description
                  }
                </p>
              )}
              {Object.entries(s.review.summary).map(([k, v]) => (
                <p key={k}>
                  {k} {v}
                </p>
              ))}
              {s.replacements.length ? (
                <>
                  <p>
                    {t('privatePayment.replacement', {
                      ids: s.replacements.join(', '),
                    })}
                  </p>
                  {action(
                    s.reviewedReplacement
                      ? frameReplacementLabels[s.reviewedReplacement.kind]
                          .approve
                      : 'Approve replacement payment',
                    () => void s.confirm(true)
                  )}
                </>
              ) : (
                action('Approve payment', () => void s.confirm())
              )}
              {action(
                s.reviewedReplacement ? 'Discard review' : 'Cancel',
                s.cancel
              )}
            </>
          ) : (
            <>
              {s.replacementDraft && (
                <>
                  <p>
                    {
                      frameReplacementLabels[s.replacementDraft.kind]
                        .description
                    }
                  </p>
                  <p>Signed payment {s.replacementDraft.selected.id}</p>
                </>
              )}
              {s.connectionFields.map(field)}
              {action(
                s.replacementDraft
                  ? frameReplacementLabels[s.replacementDraft.kind].review
                  : 'Review payment',
                () => void s.prepare()
              )}
              {s.replacementDraft && action('Back to payments', s.cancel)}
            </>
          )}
          {action('Refresh signed payments', () => void s.refresh())}
          {s.legacyId && (
            <div>
              <output>{t('privatePayment.earlier', { id: s.legacyId })}</output>
              {action(
                'Check earlier ID on paired node',
                () => void s.lookup('legacy')
              )}
            </div>
          )}
          {s.entries.map((ref) => (
            <div key={ref.genesis + ref.id}>
              <p>
                {ref.genesis} · {ref.id} ·{' '}
                {ref.expected || ref.frame
                  ? ref.sealed
                    ? 'Sealed'
                    : 'Signed'
                  : 'ID only'}
              </p>
              {action('Check stored receipt', () => void s.lookup(ref))}
              {s.canReplace(ref) && (
                <>
                  {action('Speed up payment', () =>
                    s.beginReplacement(ref, 'speed-up')
                  )}
                  {action('Cancel payment', () =>
                    s.beginReplacement(ref, 'cancel')
                  )}
                </>
              )}
              {s.canRetry(ref) &&
                action(
                  ref.sealed
                    ? 'Recheck and retry signed payment'
                    : 'Retry signed payment',
                  () => void s.retry(ref)
                )}
            </div>
          ))}
          {s.lookupResult && <output>{s.lookupResult}</output>}
          {s.receipt &&
            ('pending' in s.receipt ? (
              <output>
                {t('privatePayment.pending', { id: s.receipt.id })}
              </output>
            ) : (
              <output>
                {t('privatePayment.sealed', {
                  action: s.receipt.success
                    ? t('privatePayment.succeeded')
                    : t('privatePayment.reverted'),
                  rotation: s.receipt.rotation,
                  fee: s.receipt.fee,
                  id: s.receipt.id,
                  location:
                    'blockHash' in s.receipt
                      ? t('privatePayment.block', { hash: s.receipt.blockHash })
                      : t('privatePayment.root', { hash: s.receipt.root }),
                })}
              </output>
            ))}
          {action('Lock private account', s.lock)}
        </>
      )}
      {s.error && <p role="alert">{s.error}</p>}
      {action('Back', onBack)}
    </section>
  );
}
