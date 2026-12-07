import React from 'react';
import * as SecureStore from 'expo-secure-store';
import { AppState, TextInput } from 'react-native';
import {
  privateLabels,
  usePrivateZksysProfile,
  type PrivateFields,
} from '../../../../source/wallet/usePrivateZksysProfile';
import { ensureNativeCryptoReady } from '../platform/cryptoBootstrap';
import { walletFetch } from '../platform/http';
import { createNativeSentryCryptoExecutor } from '../crypto/sentryCrypto.native';
import { Button, Card, Header, Screen, Text } from '../ui';
const storeKey = 'privateZksysEncryptedAccount.v1',
  idKey = storeKey + '.lastId';
const prefs = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
let registering = false;
const storage = {
  async read() {
    return (await SecureStore.getItemAsync(storeKey)) ?? undefined;
  },
  async last() {
    return (await SecureStore.getItemAsync(idKey)) ?? undefined;
  },
  async signed(id: string) {
    await SecureStore.setItemAsync(idKey, id, prefs);
  },
  async save(value: string) {
    if (registering) throw Error('Another profile is being enrolled.');
    registering = true;
    try {
      const prior = await SecureStore.getItemAsync(storeKey);
      if (prior && prior !== value)
        throw Error('Another private profile is already enrolled.');
      await SecureStore.setItemAsync(storeKey, value, prefs);
    } finally {
      registering = false;
    }
  },
};
const ports = async () => ({
  crypto: await ensureNativeCryptoReady(),
  fetch: walletFetch as typeof fetch,
  run: createNativeSentryCryptoExecutor(),
});
const onLock = (fn: () => void) => {
  const s = AppState.addEventListener('change', (state) => {
    if (state !== 'active') fn();
  });
  return () => s.remove();
};
export function PrivateZksysProfile({ onBack }: { onBack(): void }) {
  const s = usePrivateZksysProfile(ports, onLock, storage);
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
      <Header title="Private zkSYS payments" onBack={onBack} />
      {!s.account ? (
        <>
          {field('password')}
          {field('backup')}
          {action('Create private account', () => void s.unlock(true))}
          {action('Unlock backup', () => void s.unlock(false))}
        </>
      ) : (
        <>
          <Text selectable>Sender {s.account.sender}</Text>
          <Text selectable>Encrypted backup {s.account.backup}</Text>
          {s.review ? (
            <>
              <Text>Review private payment</Text>
              {Object.entries(s.review.summary).map(([k, v]) => (
                <Text key={k}>
                  {k} {v}
                </Text>
              ))}
              {action('Approve payment', () => void s.confirm())}
              {action('Cancel', s.cancel)}
            </>
          ) : (
            <>
              {(
                ['manifest', 'port', 'key', 'recipient', 'amount'] as const
              ).map(field)}
              {action('Review payment', () => void s.prepare())}
            </>
          )}
          {s.signedId && (
            <>
              <Text selectable>Last signed transaction {s.signedId}</Text>
              {action('Check stored receipt', () => void s.lookup())}
            </>
          )}
          {s.lookupResult && <Text selectable>{s.lookupResult}</Text>}
          {s.receipt && (
            <Text selectable>
              Action {s.receipt.success ? 'succeeded' : 'reverted'} · Rotation{' '}
              {s.receipt.rotation} · Fee {s.receipt.fee} · Transaction{' '}
              {s.receipt.id} · Root {s.receipt.root}
            </Text>
          )}
          {action('Lock private account', s.lock)}
        </>
      )}
      {s.error && <Text>{s.error}</Text>}
    </Screen>
  );
}
