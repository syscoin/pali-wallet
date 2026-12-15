import { registerRootComponent } from 'expo';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import React, { useEffect, useState } from 'react';
import { Platform, Text } from 'react-native';
import { openDatabaseAsync } from 'expo-sqlite';
import { readNativeExecutionCode, readNativeExecutionTiming } from '../../../source/scripts/sentryCrypto/nativeExecutionDiagnostic.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { requireSqlCipher } from '../src/storage/sqlCipher.ts';
import { assertQualificationBuild } from './launch-parameters.ts';
import { createQualificationCredentialPort } from './fixture-credentials.ts';
import { ensureNativeCryptoReady } from '../src/platform/cryptoBootstrap';
import type { OpenWalletStorage } from '../src/storage/types.ts';
import type { SentryCryptoJob, SentryCryptoResult } from '../../../source/wallet/sentryCryptoJobs.ts';
import type { KeyringRuntime } from '../src/custody/keyringRuntime.ts';

async function run(update: (text: string) => void) {
  assertQualificationBuild(
    Constants.expoConfig?.ios?.bundleIdentifier,
    Constants.expoConfig?.android?.package
  );
  const path = FileSystem.documentDirectory + 'payment-history-';
  const phases = ['first', 'restart', 'issue', 'spend', 'speed-up', 'cancel'] as const;
  let phase: (typeof phases)[number] | undefined;
  for (const candidate of phases)
    if (!(await FileSystem.getInfoAsync(path + candidate + '.json')).exists) {
      phase = candidate;
      break;
    }
  if (!phase) {
    update('complete');
    return;
  }
  const started = Date.now();
  let stage = 'launch', completedJobs = 0;
  let workerFailure: object | undefined;
  const store = (value: string) => {
    stage = value;
    update(stage);
    void FileSystem.writeAsStringAsync(path + 'stage.txt', stage);
  };
  try {
    store('crypto');
    const crypto = await ensureNativeCryptoReady();
    const [
      { qualifyPaymentHistoryRestart },
      { createKeyringRuntimeFactory },
      { NativeCustodyAuthority },
      { openNativeWalletStorage },
      { loadNativeKeyringSdk },
      { createNativeSentryCryptoExecutor },
      { nativeCompactStore },
    ] = await Promise.all([
      import('./payment-history-restart.ts'),
      import('../src/custody/keyringRuntime.ts'),
      import('../src/custody/authority.ts'),
      import('../src/storage/native'),
      import('../src/custody/keyringSdk.ts'),
      import('../src/crypto/sentryCrypto.native.ts'),
      import('../src/custody/nativeCompactStore.ts'),
    ]);
    const options = {
      keychainService: 'org.pali.qualification.payment-history',
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: false,
    };
    const credentialPort = createQualificationCredentialPort(
      {
        get: (name) => SecureStore.getItemAsync(name, options),
        set: (name, value) => SecureStore.setItemAsync(name, value, options),
        remove: (name) => SecureStore.deleteItemAsync(name, options),
      },
      Constants.expoConfig?.ios?.bundleIdentifier,
      Constants.expoConfig?.android?.package
    );
    const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const openStorage = async () => {
      if (Platform.OS !== 'ios')
        return openNativeWalletStorage({
          randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
          digest,
        });
      // CoreSimulator cannot verify iOS data-protection classes. Exercise actual SQLCipher in a separate synthetic wallet.
      const db = await openDatabaseAsync('qualification-payment-history.sqlite', { useNewConnection: true });
      const alias = 'payment-history-database-key';
      let key = await SecureStore.getItemAsync(alias, options);
      if (!key) {
        key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('');
        await SecureStore.setItemAsync(alias, key, options);
      }
      await requireSqlCipher(db, key, (stage) => store('sqlcipher: ' + stage));
      store('checking schema');
      return SqliteWalletStorage.open(
        {
          execAsync: (sql) => db.execAsync(sql),
          runAsync: (sql, args = []) => db.runAsync(sql, [...args]),
          getFirstAsync: (sql, args = []) => db.getFirstAsync(sql, [...args]),
          getAllAsync: (sql, args = []) => db.getAllAsync(sql, [...args]),
          closeAsync: () => db.closeAsync(),
        },
        digest,
        'a1'.repeat(16),
        true
      );
    };
    const confirmedParent =
      phase === 'spend' || phase === 'speed-up' || phase === 'cancel'
        ? JSON.parse(await FileSystem.readAsStringAsync(path + 'issue.json')).publicParentHex
        : undefined;
    const pendingParent =
      phase === 'speed-up' || phase === 'cancel'
        ? JSON.parse(
            await FileSystem.readAsStringAsync(path + (phase === 'speed-up' ? 'spend' : 'speed-up') + '.json')
          ).publicParentHex
        : undefined;
    const compactPaymentStore = nativeCompactStore('sys-payment-v1.');
    let reservedPublicKey: string | undefined;
    let wallet: OpenWalletStorage | undefined;
    const result = await qualifyPaymentHistoryRestart(
      phase,
      (fetch) => {
        const worker = createNativeSentryCryptoExecutor();
        const execute = async <T extends SentryCryptoResult>(job: SentryCryptoJob, guard: () => void) => {
          // Custody intentionally normalizes failures. Retain only fixed diagnostics from the isolated worker.
          const result = await worker<T>(job, guard).catch((error: unknown) => {
            workerFailure = {
              type: job.type,
              nativeExecutionCode: readNativeExecutionCode(error),
              nativeExecutionTiming: readNativeExecutionTiming(error),
            };
            throw error;
          });
          completedJobs++;
          if (job.type === 'signRegtestShrincsPayment' && job.reservedSlot === 0)
            reservedPublicKey = job.expectedPublicKey;
          return result;
        };
        const factory = createKeyringRuntimeFactory({
          credentialPort,
          utxoFetch: fetch,
          slhExecution: null,
          readEvmRetirement: null,
          isAuthenticationActive: () => false,
          ensureCryptoReady: async () => {},
          loadSdk: loadNativeKeyringSdk,
          runSentryCrypto: execute,
          compactPaymentStore,
          paymentWatchStore: nativeCompactStore('sys-payment-watch-v1.'),
          openStorage: async () => (wallet = await openStorage()),
        });
        let runtime!: KeyringRuntime;
        return {
          owner: new NativeCustodyAuthority({
            async open() {
              runtime = (await factory.open()) as KeyringRuntime;
              return runtime;
            },
          }),
          runtime: () => runtime,
        };
      },
      store,
      confirmedParent,
      pendingParent
    );
    let secondReservationRefused: boolean | undefined;
    if (phase === 'spend') {
      if (!reservedPublicKey || !wallet) throw Error('Missing compact signing observation');
      const [{ utxoCompactSuccessorJournal }, { Transaction }, { getUtxoNetwork }, { Buffer }] =
        await Promise.all([
          import('../../../source/wallet/utxoCompactSuccessor.ts'),
          import('bitcoinjs-lib'),
          import('../src/core/utxoNetworks.ts'),
          import('buffer'),
        ]);
      const parent = Transaction.fromHex(confirmedParent);
      const output = {
        genesisHash: getUtxoNetwork('syscoin').genesisHash,
        txid: parent.getId(),
        vout: 1,
        script: Buffer.from(parent.outs[1]!.script).toString('hex'),
        publicKey: reservedPublicKey,
      };
      const journal = utxoCompactSuccessorJournal(compactPaymentStore, await wallet.getWalletFingerprint());
      secondReservationRefused = (await journal.reserve(output, 'confirmed', () => {})) === undefined;
      if (!secondReservationRefused) throw Error('A second reservation unexpectedly succeeded');
    }
    await FileSystem.writeAsStringAsync(
      path + phase + '.tmp',
      JSON.stringify({
        ...result,
        secondReservationRefused,
        storage: Platform.OS === 'ios' ? 'qualification-sqlcipher' : 'native-protected-sqlcipher',
        sessionId: Constants.sessionId,
      })
    );
    await FileSystem.moveAsync({ from: path + phase + '.tmp', to: path + phase + '.json' });
    update('complete');
  } catch (error) {
    await FileSystem.writeAsStringAsync(
      path + 'error.tmp',
      JSON.stringify({
        stage, elapsedMs: Date.now() - started, completedJobs, workerFailure,
        message: String(error),
        code: typeof error === 'object' && error && 'code' in error ? error.code : undefined,
      })
    );
    await FileSystem.moveAsync({ from: path + 'error.tmp', to: path + 'error.json' });
    update('failed');
  }
}

function PaymentHistoryRestart() {
  const [stage, update] = useState('booting');
  useEffect(() => {
    void run(update);
  }, []);
  return <Text>{stage}</Text>;
}
registerRootComponent(PaymentHistoryRestart);
