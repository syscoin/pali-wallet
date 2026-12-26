import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  localPaymentLock,
  privateReceiptJournal,
} from '../../../../source/wallet/privateReceiptJournal';
import { privateFrameSlots } from '../../../../source/wallet/privateFrameSlots';
import React, { useState } from 'react';
import {
  frameActivity,
  framePaymentReview,
} from '../../../../source/pages/Settings/framePaymentReview';
import { usePrivateFreshSigner } from '../crypto/usePrivateFreshSigner';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform, TextInput } from 'react-native';
import {
  privateLabels,
  frameReplacementLabels,
  usePrivateZksysProfile,
  type PrivateFields,
} from '../../../../source/wallet/usePrivateZksysProfile';
import { ensureNativeCryptoReady } from '../platform/cryptoBootstrap';
import { requireNativeModule } from 'expo-modules-core';
import { createNativeSentryCryptoExecutor } from '../crypto/sentryCrypto.native';
import { Button, Card, Header, Screen, Text } from '../ui';
const storeKey = 'privateZksysEncryptedAccount.v1';
const prefs = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const localLock = localPaymentLock();
// Only iOS has a device-local write acknowledgment for these one-time slots.
// Android SecureStore can resolve even if its preferences commit failed.
// Android and web must never grant compact signing via this adapter.
const frameSlotKey = storeKey + '.local-frame-slots.v1';
const frameSlots =
  Platform.OS === 'ios'
    ? privateFrameSlots({
        read: () => SecureStore.getItemAsync(frameSlotKey, prefs),
        write: (value) => SecureStore.setItemAsync(frameSlotKey, value, prefs),
        lock: (task) => localLock(frameSlotKey, task),
      })
    : undefined;
const storage = {
  frameSlots,
  legacy: async () =>
    (await SecureStore.getItemAsync(storeKey + '.lastId')) ?? undefined,
  async read() {
    return (await SecureStore.getItemAsync(storeKey)) ?? undefined;
  },
  ...privateReceiptJournal(
    () => AsyncStorage.getAllKeys(),
    (key, value) => AsyncStorage.setItem(key, value),
    (key) => AsyncStorage.getItem(key),
    localPaymentLock()
  ),
  async save(value: string, locallyGenerated = false) {
    await localLock(storeKey, async () => {
      const prior = await SecureStore.getItemAsync(storeKey);
      if (prior && prior !== value)
        throw Error('Another private profile is already enrolled.');
      if (!prior) {
        if (!locallyGenerated) await frameSlots?.save(value, false);
        await SecureStore.setItemAsync(storeKey, value, prefs);
        if (locallyGenerated) await frameSlots?.save(value, true);
      }
    });
  },
};
const ports = async () => ({
  crypto: await ensureNativeCryptoReady(),
  fetch,
  nativePost: (port: number, nonce: string, auth: string, body: string) =>
    requireNativeModule('PaliSentryCrypto').privateLoopbackPost(
      port,
      nonce,
      auth,
      body
    ),
  run: createNativeSentryCryptoExecutor(),
});
const onLock = (fn: () => void) => {
  const s = AppState.addEventListener('change', (state) => {
    if (state !== 'active') fn();
  });
  return () => s.remove();
};
export function PrivateZksysProfile({ onBack }: { onBack(): void }) {
  const fresh = usePrivateFreshSigner();
  const s = usePrivateZksysProfile(
    async () => ({ ...(await ports()), createFresh: fresh.createFresh }),
    onLock,
    storage
  );
  const payment = s.review
    ? framePaymentReview(
        'kind' in s.review ? s.review.kind : '',
        s.review.summary
      )
    : undefined;
  const [expandedReview, setExpandedReview] = useState<typeof s.review>();
  const [backupAccount, setBackupAccount] = useState<typeof s.account>();
  const showBackup = !!s.account && backupAccount === s.account;
  const proposed = frameActivity(
    s.review && 'intent' in s.review ? s.review.intent : undefined
  );
  const lookedUp = frameActivity(
    'lookupIntent' in s ? s.lookupIntent : undefined
  );
  const field = (k: keyof PrivateFields) => (
    <Card key={k}>
      <Text>{privateLabels[k]}</Text>
      <TextInput
        accessibilityLabel={privateLabels[k]}
        style={{ color: 'white', minHeight: 44 }}
        value={s.fields[k]}
        editable={!s.busy}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={k === 'password' || k === 'key'}
        onChangeText={(v) => s.set(k, v)}
      />
    </Card>
  );
  const action = (title: string, fn: () => void) => (
    <Button title={title} disabled={s.busy} onPress={fn} />
  );
  return (
    <Screen>
      {fresh.host}
      <Header
        title="zkSYS Frames"
        subtitle="Private node preview"
        onBack={onBack}
      />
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
            <Text selectable>
              Legacy enrollment address {s.enrollmentSender}
            </Text>
          )}
          {s.sender && <Text selectable>Receive to {s.sender}</Text>}
          {action(
            showBackup ? 'Hide encrypted backup' : 'Show encrypted backup',
            () => setBackupAccount(showBackup ? undefined : s.account)
          )}
          {showBackup && <Text selectable>{s.account.backup}</Text>}
          {s.review ? (
            <>
              <Text>
                {s.reviewedReplacement
                  ? frameReplacementLabels[s.reviewedReplacement.kind].review
                  : 'Review private payment'}
              </Text>
              {s.reviewedReplacement && (
                <Text>
                  {
                    frameReplacementLabels[s.reviewedReplacement.kind]
                      .description
                  }
                </Text>
              )}
              {payment ? (
                <>
                  {!s.reviewedReplacement && (
                    <Text>{proposed?.title ?? payment.intent}</Text>
                  )}
                  <Card>
                    {payment.primary.map(({ label, value }) => (
                      <Text key={label} selectable>
                        {label}: {value}
                      </Text>
                    ))}
                  </Card>
                  {action(
                    expandedReview === s.review
                      ? 'Hide frame details'
                      : 'Show frame details',
                    () =>
                      setExpandedReview(
                        expandedReview === s.review ? undefined : s.review
                      )
                  )}
                  {expandedReview === s.review && (
                    <Card>
                      {payment.details.map(({ label, value }) => (
                        <Text key={label} selectable>
                          {label}: {value}
                        </Text>
                      ))}
                    </Card>
                  )}
                </>
              ) : (
                Object.entries(s.review.summary).map(([k, v]) => (
                  <Text key={k}>
                    {k} {v}
                  </Text>
                ))
              )}
              {s.replacements.length ? (
                <>
                  <Text>
                    A signed payment already uses this rotation. Either
                    transaction could seal. Pending IDs:{' '}
                    {s.replacements.join(', ')}
                  </Text>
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
                  <Text>
                    {
                      frameReplacementLabels[s.replacementDraft.kind]
                        .description
                    }
                  </Text>
                  <Text>Signed payment {s.replacementDraft.selected.id}</Text>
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
          <Text>Activity</Text>
          {action('Refresh signed payments', () => void s.refresh())}
          {s.legacyId && (
            <Card>
              <Text selectable>Earlier signed ID · {s.legacyId}</Text>
              {action(
                'Check earlier ID on paired node',
                () => void s.lookup('legacy')
              )}
            </Card>
          )}
          {s.entries.map((ref) => (
            <Card key={ref.genesis + ref.id}>
              <Text selectable>
                {ref.genesis} · {ref.id} ·{' '}
                {ref.expected || ref.frame
                  ? ref.sealed
                    ? 'Sealed'
                    : 'Signed'
                  : 'ID only'}
              </Text>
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
            </Card>
          ))}
          {lookedUp && (
            <Card>
              <Text>
                {lookedUp.title} · {lookedUp.status}
              </Text>
              <Text selectable>From: {lookedUp.sender}</Text>
              <Text selectable>To: {lookedUp.recipient}</Text>
              <Text selectable>Amount (base units): {lookedUp.amount}</Text>
              {lookedUp.rotationConfirmed && (
                <Text>Account key rotation confirmed</Text>
              )}
            </Card>
          )}
          {s.lookupResult && <Text selectable>{s.lookupResult}</Text>}
          {s.receipt &&
            ('pending' in s.receipt ? (
              <Text>Submitted {s.receipt.id} · Awaiting a sealed receipt</Text>
            ) : (
              <Text>
                Action {s.receipt.success ? 'succeeded' : 'reverted'} · Rotation{' '}
                {s.receipt.rotation} · Fee {s.receipt.fee} · Transaction{' '}
                {s.receipt.id} ·{' '}
                {'blockHash' in s.receipt
                  ? 'Block ' + s.receipt.blockHash
                  : 'Root ' + s.receipt.root}
              </Text>
            ))}
          {action('Lock private account', s.lock)}
        </>
      )}
      {s.error && <Text>{s.error}</Text>}
    </Screen>
  );
}
