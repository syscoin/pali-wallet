import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { createGuardianFlow } from '../../../../source/wallet/guardianFlow.mjs';
import type { GuardianAccess } from '../../../../source/wallet/guardianHdAccess';
import { guardianNetwork } from '../../../../source/wallet/guardianNetwork';
import { localPaymentLock, privateReceiptJournal } from '../../../../source/wallet/privateReceiptJournal';
import { useGuardianPanel } from '../../../../source/wallet/useGuardianPanel';
import { useNativeTranslation } from '../platform/localization';
import { Button, Header, Notice, Screen, colors } from '../ui';
import { GuardianPanel } from './GuardianPanel';

export type GuardianPayment = Readonly<{ asset: 'SYS' | 'zkSYS'; recipient: string; amount: string }>;

export type GuardianEntry = Readonly<{
  scope: string;
  open(lifetime: AbortSignal, current: () => void): Promise<GuardianAccess>;
}>;

const prefix = 'pali.guardian.hd.v1.';
const storage = privateReceiptJournal(
  async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)),
  (key, value) => AsyncStorage.setItem(prefix + key, value),
  key => AsyncStorage.getItem(prefix + key),
  localPaymentLock()
);

type Connection = Parameters<typeof useGuardianPanel>[0];
function Connected({ connection, onExit }: { connection: Connection; onExit(): void }) {
  const view = useGuardianPanel(connection, onExit);
  return <Screen scrollResetKey={view.title}><GuardianPanel view={view} /></Screen>;
}

export function NativeGuardianHd({ open, onBack, payment }: Pick<GuardianEntry, 'open'> & { onBack(): void; payment?: GuardianPayment }) {
  const { t } = useNativeTranslation();
  const transport = guardianNetwork();
  const mounted = useRef(false);
  const active = useRef<AbortController | null>(null);
  const [connection, setConnection] = useState<Connection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const close = () => {
    active.current?.abort();
    active.current = null;
  };
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; close(); };
  }, [open]);
  const exit = () => { close(); onBack(); };

  async function unlock() {
    if (!transport || !mounted.current || active.current || AppState.currentState !== 'active') return;
    const owner = new AbortController();
    active.current = owner;
    setBusy(true);
    setError(false);
    const current = () => {
      if (owner.signal.aborted || owner !== active.current) throw Error('CANCELLED');
    };
    try {
      const access = await open(owner.signal, current);
      current();
      // The operating system may suspend the app during credential verification.
      // Once authenticated, even a brief interruption ends this session.
      if (AppState.currentState !== 'active') throw Error('CANCELLED');
      const life = AppState.addEventListener('change', state => {
        if (state !== 'active' && active.current === owner) {
          close();
          setConnection(undefined);
          setBusy(false);
        }
      });
      owner.signal.addEventListener('abort', () => life.remove(), { once: true });
      const flow = await createGuardianFlow(access, storage, transport);
      if (owner.signal.aborted) { flow.close(); return; }
      owner.signal.addEventListener('abort', () => flow.close(), { once: true });
      let initial = flow.view();
      if (payment) {
        const { asset, recipient, amount } = payment;
        initial = await flow.act({ rev: initial.rev, op: 'compose', asset, recipient, amount });
        current();
      }
      setConnection({
        initial,
        async send(cmd: unknown) {
          current();
          const view = await flow.act(cmd);
          current();
          return view;
        },
        close: () => owner.abort(),
      });
      setBusy(false);
    } catch {
      if (active.current === owner) {
        close();
        setError(true);
        setBusy(false);
      }
    }
  }

  return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {connection ? <Connected connection={connection} onExit={exit} /> : <Screen>
        <Header title={t(payment ? 'guardian.send' : 'mobile.settings.guardianTitle')} subtitle={transport ? t('mobile.settings.guardianUnlock') : t('guardian.notReady')} onBack={exit} />
        {error && <Notice title={t('mobile.settings.guardianError')} tone="red" announce />}
        {transport && <Button title={t('mobile.settings.guardianOpen')} icon="shield" busy={busy} disabled={busy} onPress={unlock} />}
      </Screen>}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
