import React, { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { EVM_NETWORK_DEFINITIONS } from '../../../../source/shared/evmNetworks';
import type { NevmHistoryItem } from '../../../../source/wallet/nevmFrameService';
import type { NativeNevmWalletAccount, NativeNevmWalletApproval, NativeNevmWalletDraft } from '../custody/keyringRuntime';
import type { NativeNetworkRegistration } from '../custody/networkContext';
import { createNativePrivateAuthenticationScope, type NativePrivateAuthenticationScope } from '../custody/privateAuthentication';
import { useNativeTranslation } from '../platform/localization';
import { Button, Card, colors, Header, Notice, Screen, Text } from '../ui';
import { WalletModal } from '../ui/WalletModal';
import { WalletBackHandler } from '../ui/WalletBackHandler';
import { allowsPrivateAuthenticationInterruption } from './privateAuthenticationLifecycle';

function explorerTransaction(network: NativeNetworkRegistration, hash?: string) {
  if (!hash || !/^0x[0-9a-f]{64}$/i.test(hash) || !['57', '5700'].includes(network.chainId)) return;
  const explorer = EVM_NETWORK_DEFINITIONS.find(entry => entry.network.chainId === Number(network.chainId))?.network.explorer;
  if (explorer) return `${explorer.replace(/\/$/, '')}/tx/${hash}`;
}

type Props = {
  accountLabel: string;
  network: NativeNetworkRegistration;
  draft: NativeNevmWalletDraft;
  assertOwner(): void;
  open(draft: NativeNevmWalletDraft, signal: AbortSignal, check: () => void, authentication: NativePrivateAuthenticationScope,
    onBroadcast: (hash: string) => void): Promise<NativeNevmWalletApproval>;
  onBack(dispatched: boolean): void;
};

type Attempt = {
  lifetime: AbortController;
  authentication: NativePrivateAuthenticationScope;
  review?: NativeNevmWalletApproval;
  timer?: ReturnType<typeof setTimeout>;
  claimed: boolean;
  hash?: string;
};

function retire(attempt: Attempt | null) {
  if (!attempt || attempt.lifetime.signal.aborted) return;
  clearTimeout(attempt.timer);
  attempt.lifetime.abort();
  attempt.authentication.retire();
  attempt.review?.close();
  attempt.review = undefined;
}

export function NativeNevmWalletSend({ draft, network, accountLabel, open, assertOwner, onBack }: Props) {
  const { t } = useNativeTranslation();
  const [phase, setPhase] = useState<'draft' | 'opening' | 'review' | 'signing' | 'failed' | 'funding' | 'sent' | 'unknown'>('draft');
  const [frame, setFrame] = useState<NativeNevmWalletApproval['view']>();
  const [hash, setHash] = useState<string>();
  const [explorerUnavailable, setExplorerUnavailable] = useState(false);
  const active = useRef<Attempt | null>(null);
  const mounted = useRef(false);
  const latestBack = useRef(onBack);
  useLayoutEffect(() => { latestBack.current = onBack; }, [onBack]);
  const exit = () => {
    if (!mounted.current) return;
    mounted.current = false;
    retire(active.current);
    latestBack.current(!!active.current?.hash);
  };
  useLayoutEffect(() => {
    mounted.current = true;
    const interrupted = (state: string) => {
      const auth = active.current?.authentication;
      if (!auth || !allowsPrivateAuthenticationInterruption(auth, state)) exit();
    };
    const back = WalletBackHandler.addEventListener('hardwareBackPress', () => { exit(); return true; });
    const state = AppState.addEventListener('change', next => { if (next !== 'active') interrupted(next); });
    const blur = AppState.addEventListener('blur', () => interrupted('blur'));
    return () => {
      mounted.current = false;
      retire(active.current);
      back.remove(); state.remove(); blur.remove();
    };
  }, [draft, open]);

  async function prepare() {
    if (!mounted.current || active.current || AppState.currentState !== 'active') return;
    const attempt: Attempt = { lifetime: new AbortController(), authentication: createNativePrivateAuthenticationScope(), claimed: false };
    active.current = attempt;
    setPhase('opening');
    const check = () => {
      if (!mounted.current || active.current !== attempt || attempt.lifetime.signal.aborted ||
          (attempt.claimed && AppState.currentState !== 'active')) throw Error('CANCELLED');
      assertOwner();
    };
    // The service checks expiry on use. Also retire its key while a review sits idle.
    attempt.timer = setTimeout(() => {
      if (active.current !== attempt || !mounted.current) return;
      retire(attempt);
      setPhase(attempt.hash ? 'unknown' : 'failed');
    }, 300_000);
    try {
      check();
      const review = await open(draft, attempt.lifetime.signal, check, attempt.authentication, value => {
        check();
        attempt.hash = value;
        setHash(value);
      });
      if (attempt.lifetime.signal.aborted) { review.close(); return; }
      attempt.review = review;
      check();
      if (AppState.currentState !== 'active') throw Error('CANCELLED');
      setFrame(review.view);
      if (review.view.infoOnly) {
        retire(attempt);
        setPhase('funding');
      } else setPhase('review');
    } catch {
      if (attempt.lifetime.signal.aborted) return;
      retire(attempt);
      setPhase('failed');
    }
  }

  async function confirm() {
    const attempt = active.current;
    if (!mounted.current || !attempt?.review || attempt.claimed || attempt.lifetime.signal.aborted ||
        attempt.review.view !== frame || frame.infoOnly || AppState.currentState !== 'active') return;
    attempt.claimed = true;
    setPhase('signing');
    try {
      assertOwner();
      const result = await attempt.review.confirm();
      if (attempt.lifetime.signal.aborted) return;
      if (!attempt.hash || attempt.hash !== result) throw Error('CANCELLED');
      setPhase('sent');
    } catch {
      if (!attempt.lifetime.signal.aborted) setPhase(attempt.hash ? 'unknown' : 'failed');
    } finally { retire(attempt); }
  }

  const busy = phase === 'opening' || phase === 'signing';
  const explorer = (phase === 'sent' || phase === 'unknown') && explorerTransaction(network, hash);
  async function viewTransaction() {
    if (!explorer || !mounted.current || active.current?.hash !== hash || AppState.currentState !== 'active') return;
    try {
      assertOwner();
      await Linking.openURL(explorer);
    } catch { if (mounted.current) setExplorerUnavailable(true); }
  }
  return <SafeAreaView edges={['top', 'bottom']} style={s.container}><Screen scrollResetKey={phase} footer={<>
    {(phase === 'draft' || phase === 'review' || busy) && <Button
      title={busy ? t('mobile.dappConsent.messageReview.pleaseWait') : frame?.button ?? t('mobile.recoveryStatusViews.operation.reviewTransaction')}
      disabled={busy} onPress={phase === 'review' ? confirm : prepare} />}
    {explorer && <Button title={t('home.viewOnExplorer')} onPress={viewTransaction} />}
    <Button title={t(hash ? 'buttons.close' : 'buttons.back')} variant="secondary" onPress={exit} />
  </>}>
    <Header title={t('settings.pqFrameAccount')} onBack={exit} />
    {phase === 'sent' && <Text accessibilityRole="header" style={s.title}>{t('mobile.common.transactionSubmitted')}</Text>}
    {phase === 'unknown' && <Notice title={t('mobile.connections.psbt.deliveryTitle')} body={t('mobile.infrastructure.unknown')} />}
    {hash && <Text selectable style={s.address}>{hash}</Text>}
    {explorerUnavailable && <Text accessibilityLiveRegion="polite">{t('mobile.activityViews.nativeActivity.couldNotOpenTheExplorer')}</Text>}
    {phase === 'failed' && <Notice title={t('mobile.dappConsent.dappControlReview.requestUnavailable')}
      body={t('mobile.sendAssetViews.utxo.thisReviewIsNoLongerAvailableOpenANewReview')} />}
    <Card style={s.card}>
      <Text>{accountLabel}</Text>
      {!frame && <>
        <Text>{t('mobile.connections.network', { network: network.name, chainId: network.chainId })}</Text>
        <Text style={s.label}>{t('assetTransfer.recipient')}</Text>
        <Text selectable style={s.address}>{draft.payment.recipient}</Text>
        <Text style={s.label}>{t('send.amount')}</Text>
        <Text>{draft.payment.amount} {network.chainId === '5700' ? 'tSYS' : 'SYS'}</Text>
      </>}
    </Card>
    {frame && <Card style={s.card}>
      <Text accessibilityRole="header" style={s.title}>{frame.title}</Text>
      <Text>{frame.description}</Text>
      {frame.rows.map(({ label, value }, index) => <View key={index}>
        <Text style={s.label}>{label}</Text>
        <Text selectable style={s.address}>{value}</Text>
      </View>)}
    </Card>}
  </Screen></SafeAreaView>;
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  card: { padding: 20, gap: 12 },
  title: { fontSize: 21, lineHeight: 28, fontWeight: '700' },
  label: { fontSize: 14, lineHeight: 20, color: colors.muted },
  address: { fontSize: 15, lineHeight: 22 },
});

type HistoryVisit = {
  lifetime: AbortController;
  authentication: NativePrivateAuthenticationScope;
  timer?: ReturnType<typeof setTimeout>;
};

type HistoryProps = Pick<Props, 'network' | 'accountLabel' | 'assertOwner'> & {
  account: NativeNevmWalletAccount;
  read(account: NativeNevmWalletAccount, signal: AbortSignal, check: () => void,
    authentication: NativePrivateAuthenticationScope): Promise<readonly NevmHistoryItem[]>;
};

function retireHistory(visit: HistoryVisit) {
  clearTimeout(visit.timer);
  visit.lifetime.abort();
  visit.authentication.retire();
}

export function NativeNevmWalletHistory({ account, network, accountLabel, read, assertOwner }: HistoryProps) {
  const { t } = useNativeTranslation();
  const mounted = useRef(false);
  const active = useRef<HistoryVisit | null>(null);
  const [view, setView] = useState<{ visit: HistoryVisit; rows?: readonly NevmHistoryItem[]; failed?: boolean }>();
  const [linkError, setLinkError] = useState('');
  const dismiss = (visit: HistoryVisit) => {
    if (active.current !== visit) return;
    active.current = null;
    retireHistory(visit);
    setView(undefined);
    setLinkError('');
  };
  useLayoutEffect(() => {
    mounted.current = true;
    const interrupted = (state: string) => {
      const visit = active.current;
      if (visit && !allowsPrivateAuthenticationInterruption(visit.authentication, state)) dismiss(visit);
    };
    const state = AppState.addEventListener('change', next => { if (next !== 'active') interrupted(next); });
    const blur = AppState.addEventListener('blur', () => interrupted('blur'));
    return () => {
      mounted.current = false;
      if (active.current) retireHistory(active.current);
      active.current = null;
      state.remove(); blur.remove();
    };
  }, []);

  async function show() {
    if (!mounted.current || active.current || AppState.currentState !== 'active') return;
    const visit: HistoryVisit = { lifetime: new AbortController(), authentication: createNativePrivateAuthenticationScope() };
    active.current = visit;
    setView({ visit });
    visit.timer = setTimeout(() => dismiss(visit), 300_000);
    const check = () => {
      if (active.current !== visit || visit.lifetime.signal.aborted) throw Error('CANCELLED');
      assertOwner();
    };
    try {
      check();
      const rows = await read(account, visit.lifetime.signal, check, visit.authentication);
      check();
      if (AppState.currentState !== 'active') { dismiss(visit); return; }
      setView({ visit, rows });
    } catch {
      if (active.current === visit) setView({ visit, failed: true });
    } finally { visit.authentication.retire(); }
  }

  async function openTransaction(visit: HistoryVisit, id: string) {
    const url = explorerTransaction(network, id);
    if (!url || active.current !== visit || AppState.currentState !== 'active') return;
    try {
      assertOwner();
      await Linking.openURL(url);
    } catch { if (active.current === visit) setLinkError(id); }
  }

  const title = 'Recent Frame payments';
  // Present after authentication so Android's credential window cannot dismiss the result.
  return <>
    <Button title={view ? t('mobile.common.checking') : title} variant="secondary" size="compact" disabled={!!view} onPress={show} />
    {view && (view.rows || view.failed ? <WalletModal onRequestClose={() => dismiss(view.visit)}>
      <SafeAreaView edges={['top', 'bottom']} style={s.container}><Screen>
        <Header title={title} subtitle={accountLabel} onBack={() => dismiss(view.visit)} />
        <Text>{t('mobile.connections.network', { network: network.name, chainId: network.chainId })}</Text>
        {view.failed && <Notice title={t('mobile.activity.unavailableTitle')} body={t('mobile.activity.unavailable')} />}
        {view.rows?.length === 0 && <Text>{t('mobile.activityViews.nativeActivity.noActivityToShow')}</Text>}
        {view.rows?.map(item => <Card key={item.id} style={s.card}>
          <Text style={s.title}>{item.amount} {item.symbol}</Text>
          <Text>{new Date(item.createdAt).toLocaleString()}</Text>
          <Text>{item.status === 'included' ? 'Included · finality not checked' :
            t(item.status === 'pending' ? 'send.pending' : item.status === 'reverted' ? 'send.reverted' : 'components.unknown')}</Text>
          {item.status === 'unknown' && <Text>{t('mobile.sendAssetViews.evm.checkTheTransactionStatusBeforeSendingAgain')}</Text>}
          <Text style={s.label}>{t('send.from')}</Text>
          <Text selectable style={s.address}>{item.sender}</Text>
          <Text style={s.label}>{t('assetTransfer.recipient')}</Text>
          <Text selectable style={s.address}>{item.recipient}</Text>
          {item.fee !== undefined && <Text>{t('send.networkFee')} · {item.fee} {item.symbol}</Text>}
          <Text style={s.label}>{t('transactions.replay.hash')}</Text>
          <Text selectable style={s.address}>{item.id}</Text>
          {linkError === item.id && <Text accessibilityLiveRegion="polite">{t('mobile.activityViews.nativeActivity.couldNotOpenTheExplorer')}</Text>}
          <Button title={t('home.viewOnExplorer')} variant="secondary" onPress={() => openTransaction(view.visit, item.id)} />
        </Card>)}
      </Screen></SafeAreaView>
    </WalletModal> : <Button title={t('buttons.cancel')} variant="secondary" size="compact" onPress={() => dismiss(view.visit)} />)}
  </>;
}
