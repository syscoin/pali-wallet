import type { NativeAccountView } from '../custody/accounts';
import { p2mrAddressChain } from '../../../../source/shared/p2mrPublication';
import { useNativeP2MRPublication } from './useNativeP2MRPublication';
import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import { useNativeTranslation } from '../platform/localization';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type { NativeConnectionError, NativeConnectionsView, NativeConnectionsSnapshot } from '../connections/types';
import { Button, Card, colors, Header, Icon, IconButton, Notice, Row, Screen, Text } from '../ui';
import { IdlePressable } from './IdleActivityBoundary';
import { DappSiteStatus } from './DappSiteStatus';
import { ConnectionQrScanner } from './ConnectionQrScanner';
import { extractPairingUri, type NativePairingEntry } from '../connections/pairingLinks';

const appInitial = (name: string) => Array.from(name.trim())[0]?.toUpperCase() || '•';
type Session = NativeConnectionsSnapshot['sessions'][number];
// Public session objects refresh on every controller publication, including errors.
const sessionIdentity = (session: Session) => JSON.stringify([session.id, session.name, session.origin,
  session.accountLabel, session.networkLabel, session.address, session.methods, session.receiver, session.expiresAt, session.returnTarget]);

const ERRORS: Record<NativeConnectionError, string> = {
  INVALID_LINK: 'mobile.connections.invalidLink',
  REQUEST_EXPIRED: 'mobile.connections.expired',
  CONTEXT_CHANGED: 'mobile.connections.contextChanged',
  UNSUPPORTED_REQUEST: 'mobile.connections.unsupported',
  CONNECTION_UNAVAILABLE: 'mobile.connections.unavailable',
  BUSY: 'mobile.connections.busy',
  BLOCKED_SITE: 'mobile.connections.blocked',
  SITE_MISMATCH: 'mobile.connections.mismatch',
  DELIVERY_UNCERTAIN: 'mobile.connections.deliveryUncertain',
};

/** Presentation groups only; the controller owns the methods actually granted. */
function permissionRows(methods: readonly string[]) {
  const groups = new Set<string>(['viewAddress']);
  for (const method of methods) {
    if (['eth_accounts', 'eth_requestAccounts', 'sys_requestAccounts'].includes(method)) continue;
    if (['eth_sendTransaction', 'wallet_sendCalls', 'sys_sign', 'sys_signAndSend'].includes(method)) groups.add('requestTransactions');
    else if (/^(personal_sign|eth_signTypedData(?:_v[34])?|sys_signSentryOperation|sys_signSentryVote)$/.test(method)) groups.add('requestSignatures');
    else if (['eth_getEncryptionPublicKey', 'eth_decrypt'].includes(method)) groups.add('requestEncryption');
    else if (['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_watchAsset', 'sys_switchChain', 'eth_changeUTXOEVM', 'sys_changeUTXOEVM'].includes(method)) groups.add('requestNetwork');
    else if (['wallet_prepareSmartAccount', 'wallet_requestSmartAccountModuleInstall', 'wallet_requestSmartAccountModuleUninstall', 'wallet_requestPermissions', 'wallet_revokePermissions', 'sys_linkSentryNode'].includes(method)) groups.add('requestAccount');
    else if (/^(eth_get|eth_(blockNumber|gasPrice|protocolVersion|syncing|call|estimateGas|coinbase|hashrate|mining|new|uninstall)|net_|web3_|personal_ecRecover|sys_(get|is|transaction)|wallet_(get|showCallsStatus))/.test(method)) groups.add('readNetwork');
    else groups.add('requestOther');
  }
  return Array.from(groups).map(key => ({ key, icon: key === 'viewAddress' || key === 'readNetwork' ? 'eye' : key === 'requestTransactions' ? 'arrow-up-right' : key === 'requestNetwork' ? 'globe' : key === 'requestAccount' ? 'wallet' : key === 'requestEncryption' ? 'lock' : 'edit' }));
}

export function NativeCallsStatus({
  view,
  controller,
}: {
  view: NonNullable<NativeConnectionsSnapshot['callsStatus']>;
  controller: NativeConnectionsView;
}) {
  const { t } = useNativeTranslation();
  const [feedback, setFeedback] = useState<{ id: string; controller: NativeConnectionsView; busy: boolean; error: boolean } | null>(null);
  const currentFeedback = feedback?.id === view.id && feedback.controller === controller ? feedback : null;
  const refreshing = currentFeedback?.busy === true, refreshError = currentFeedback?.error === true;
  const refreshOwner = useRef<{ live: boolean; busy: boolean; id: string; controller: NativeConnectionsView } | null>(null);
  useLayoutEffect(() => {
    const owner = { live: true, busy: false, id: view.id, controller };
    refreshOwner.current = owner;
    return () => { owner.live = false; };
  }, [controller, view.id]);
  const close = useCallback(
    () => {
      const owner = refreshOwner.current;
      if (owner?.id === view.id && owner.controller === controller) owner.live = false;
      controller.dismissCallsStatus(view.id);
    },
    [controller, view.id]
  );
  const refresh = async () => {
    const owner = refreshOwner.current;
    if (!owner?.live || owner.busy || owner.id !== view.id || owner.controller !== controller) return;
    owner.busy = true; setFeedback({ id: view.id, controller, busy: true, error: false });
    try { await controller.refreshCallsStatus(view.id); }
    catch { if (owner.live && refreshOwner.current === owner) setFeedback({ id: view.id, controller, busy: true, error: true }); }
    finally {
      owner.busy = false;
      if (owner.live && refreshOwner.current === owner)
        setFeedback(previous => previous?.id === view.id && previous.controller === controller ? { ...previous, busy: false } : previous);
    }
  };
  useEffect(() => {
    void controller.callsStatusShown(view.id).catch(() => undefined);
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        close();
        return true;
      }
    );
    return () => subscription.remove();
  }, [controller, view.id, close]);
  const status = view.status;
  // Only the verified Frame receipt reader establishes that rotation succeeded.
  const appReverted = !!view.frameSender && status.status === 500;
  const label =
    (
      {
        100: t('mobile.connections.pending'),
        200: t('mobile.connections.confirmed'),
        400: view.frameSender ? t('transactions.replaced') : t('mobile.connections.notSubmitted'),
        500: appReverted ? t('send.frameApplicationReverted') : t('mobile.connections.reverted'),
        600: t('mobile.connections.partiallyReverted'),
      } as Record<number, string>
    )[status.status] ?? String(status.status);
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.bg }}
      edges={['top', 'bottom']}
    >
      <Screen>
        <Header title={t('mobile.connections.bundleStatus')} onBack={close} />
        <Text>{view.origin}</Text>
        <Card style={{ padding: 16, gap: 12 }}>
          <Text>{label}</Text>
          {appReverted && <Text>{t('send.frameRotationPersisted')}</Text>}
          <Text>{t('mobile.connections.chain', { chainId: BigInt(status.chainId).toString() })}</Text>
          <Text>{status.atomic ? t('mobile.connections.atomic') : t('mobile.connections.sequential')}</Text>
          {view.frameSender && <View>
            <Text>{t('settings.pqFrameAccount')}</Text>
            <Text selectable>{view.frameSender}</Text>
          </View>}
          <Text selectable>{status.id}</Text>
        </Card>
        {status.receipts?.map((receipt) => (
          <Card key={receipt.transactionHash} style={{ padding: 16, gap: 12 }}>
            <Text>
              {receipt.status === '0x1'
                ? t('mobile.connections.transactionConfirmed')
                : appReverted ? t('send.frameApplicationReverted') : t('mobile.connections.transactionReverted')}
            </Text>
            <Text selectable>{receipt.transactionHash}</Text>
            <Text>{t('mobile.connections.block', { blockNumber: BigInt(receipt.blockNumber).toString() })}</Text>
          </Card>
        ))}
        {refreshError && <Notice title={t('mobile.connections.bundleStatus')} body={t('mobile.connections.unavailable')} />}
        {refreshing && <ActivityIndicator accessibilityLabel={t('mobile.infrastructure.refresh')} color={colors.pink} />}
        <Button title={t('mobile.infrastructure.refresh')} icon="refresh" disabled={refreshing} onPress={() => void refresh()} />
        <Button title={t('buttons.close')} variant="secondary" size="compact" onPress={close} />
      </Screen>
    </SafeAreaView>
  );
}

/** Receives public state only. Transport keys and signing handles stay in custody. */
export function NativeConnections({ controller, getP2MRPaymentActive, onBack, incomingPairing, onPairingHandled, initialScan = false, onScanStarted, onScanFinished }: {
  controller: NativeConnectionsView;
  getP2MRPaymentActive?: NativeAccountView['getP2MRPaymentActive'];
  onBack(): void;
  incomingPairing?: NativePairingEntry | null;
  onPairingHandled?(id: string, paired?: boolean): void;
  initialScan?: boolean;
  onScanStarted?(): void;
  onScanFinished?(): void;
}) {
  const { t, i18n } = useNativeTranslation();
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const snapshot = useSyncExternalStore(subscribe, controller.getSnapshot, controller.getSnapshot);
  const proposal = snapshot.proposals[0];
  const proposalId = proposal?.id, proposalOrigin = proposal?.origin, proposalExpiry = proposal?.expiresAt;
  const proposalOwner = useMemo(() => ({ controller, proposalId, proposalOrigin, proposalExpiry }), [controller, proposalId, proposalOrigin, proposalExpiry]);
  const [receiving, setReceiving] = useState<{
    owner: typeof proposalOwner; accountId: string; sourceId: string; networkId: string;
  } | null>(null);
  const [selection, setSelection] = useState<{ owner: typeof proposalOwner; accountId: string } | null>(null);
  const [clipboardError, setClipboardError] = useState(false);
  const [scanning, setScanning] = useState(initialScan);
  const [entryExpired, setEntryExpired] = useState(false);
  const [sessionSelection, setSessionSelection] = useState<{ controller: NativeConnectionsView; id: string } | null>(null);
  const [listDisconnectFailure, setListDisconnectFailure] = useState<{ controller: NativeConnectionsView; sessionKey: string } | null>(null);
  const [scopeDetails, setScopeDetails] = useState<object | null>(null);
  const [clockRevision, setClockRevision] = useState(0);
  const handledEntry = useRef<string | null>(null);
  const lifetime = useRef({ active: true, revision: 0 });
  const busy = snapshot.status === 'pairing' || snapshot.status === 'approving';
  const selectedAccountId = selection?.owner === proposalOwner && snapshot.accounts.some((account) => account.id === selection.accountId)
    ? selection.accountId : snapshot.selectedAccountId;
  const selectedPermissions = proposal?.methodsByAccount.find(account => account.accountId === selectedAccountId);
  const receiver = receiving?.owner === proposalOwner && receiving.accountId === selectedAccountId &&
    receiving.sourceId === snapshot.network?.id
    ? selectedPermissions?.receivers?.find(option => option.networkId === receiving.networkId) : undefined;
  const canApprove = !!receiver || selectedPermissions?.canApprove;
  const needsPreview = selectedPermissions?.frameSender === null || receiver?.sender === null;
  const selectedSession = snapshot.status !== 'locked' && !proposal && sessionSelection?.controller === controller && snapshot.sessions.find(session => session.id === sessionSelection.id);
  const sessionKey = selectedSession ? sessionIdentity(selectedSession) : null;
  const selectedAddress = selectedSession ? selectedSession.address : undefined;
  const paymentAddress = (p2mrAddressChain(selectedAddress) && selectedAddress) || snapshot.accounts.find(account => p2mrAddressChain(account.address))?.address;
  const { canShow: mayShowAddress } = useNativeP2MRPublication(paymentAddress || undefined, JSON.stringify([snapshot.revision, sessionKey, proposalId]), getP2MRPaymentActive);
  const sessionOwner = useMemo(() => ({ controller, selection: sessionSelection, key: sessionKey }), [controller, sessionSelection, sessionKey]);
  const sessionLife = useRef<{ owner: typeof sessionOwner; active: boolean; pending: boolean } | null>(null);
  const [sessionFeedback, setSessionFeedback] = useState<{ owner: typeof sessionOwner; busy: boolean; error: NativeConnectionError | null } | null>(null);
  const sessionBusy = sessionFeedback?.owner === sessionOwner && sessionFeedback.busy;
  const sessionError = sessionFeedback?.owner === sessionOwner ? sessionFeedback.error : null;
  const showingDisconnectFailure = snapshot.status !== 'locked' && listDisconnectFailure?.controller === controller &&
    snapshot.sessions.some(session => sessionIdentity(session) === listDisconnectFailure.sessionKey);
  const closeSession = useCallback(() => { if (sessionLife.current) sessionLife.current.active = false; setSessionSelection(null); }, []);
  useLayoutEffect(() => {
    const current = { owner: sessionOwner, active: sessionOwner.key !== null, pending: false };
    sessionLife.current = current;
    return () => { current.active = false; };
  }, [sessionOwner]);
  const deadline = proposal ? proposal.expiresAt : snapshot.status === 'pairing' ? snapshot.pairingExpiresAt : null;
  // eslint-disable-next-line react-hooks/purity -- Display the host's live public deadline; the controller remains the expiry authority.
  const remainingSeconds = deadline === null ? null : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const expired = remainingSeconds === 0;
  const countdown = remainingSeconds === null ? null : `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`;

  useEffect(() => {
    if (deadline === null || deadline <= Date.now()) return;
    const timer = setTimeout(() => setClockRevision(value => value + 1), Math.min(1000, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [deadline, clockRevision]);

  useEffect(() => {
    if (!selectedSession) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeSession();
      return true;
    });
    return () => subscription.remove();
  }, [selectedSession, closeSession]);

  useLayoutEffect(() => {
    const current = lifetime.current;
    current.active = true;
    current.revision++;
    return () => {
      current.active = false;
      current.revision++;
      controller.cancel();
    };
  }, [controller]);

  useEffect(() => {
    if (!incomingPairing || !onPairingHandled || handledEntry.current === incomingPairing.id ||
        scanning || !snapshot.connectionsEnabled || snapshot.connectionSettingsBusy || snapshot.status !== 'ready' || !snapshot.network || proposal || snapshot.accountChangeReview || snapshot.signingReview || snapshot.psbtReview) return;
    const current = lifetime.current;
    const revision = ++current.revision;
    let active = true;
    queueMicrotask(() => {
      const latest = controller.getSnapshot();
      if (!active || !current.active || current.revision !== revision || !latest.connectionsEnabled || latest.connectionSettingsBusy || latest.status !== 'ready' ||
          !latest.network || latest.proposals.length || latest.accountChangeReview || latest.signingReview || latest.psbtReview) return;
      handledEntry.current = incomingPairing.id;
      const expired = incomingPairing.expiresAt <= Date.now();
      setEntryExpired(expired);
      if (expired) {
        onPairingHandled(incomingPairing.id);
        return;
      }
      void controller.pair(incomingPairing.uri).then(
        () => onPairingHandled(incomingPairing.id, true),
        () => onPairingHandled(incomingPairing.id)
      );
    });
    return () => { active = false; };
  }, [controller, incomingPairing, onPairingHandled, proposal, scanning, snapshot.accountChangeReview, snapshot.signingReview, snapshot.psbtReview, snapshot.network, snapshot.status, snapshot.connectionsEnabled, snapshot.connectionSettingsBusy]);

  const close = () => { lifetime.current.active = false; if (sessionLife.current) sessionLife.current.active = false; lifetime.current.revision++; onScanFinished?.(); controller.cancel(); onBack(); };
  const finishScan = () => { setScanning(false); onScanFinished?.(); };
  const paste = async () => {
    if (busy || !snapshot.connectionsEnabled || snapshot.connectionSettingsBusy) return;
    const current = lifetime.current;
    const revision = ++current.revision;
    setClipboardError(false);
    setEntryExpired(false);
    let uri: string;
    try {
      uri = await Clipboard.getStringAsync();
    } catch {
      if (current.active && current.revision === revision) setClipboardError(true);
      return;
    }
    if (!current.active || current.revision !== revision) return;
    await controller.pair(extractPairingUri(uri) ?? uri).catch(() => undefined);
  };
  const invoke = (operation: () => Promise<void>) => { void operation().catch(() => undefined); };
  const changeSettings = (enabled?: boolean) => {
    const latest = controller.getSnapshot();
    if (!lifetime.current.active || latest.connectionSettingsBusy || latest.status === 'locked' || latest.status === 'unavailable') return;
    invoke(() => enabled === undefined ? controller.disconnectAll() : controller.setConnectionsEnabled(enabled));
  };
  const disconnectFromList = async (session: Session) => {
    const current = lifetime.current;
    if (!current.active || !controller.getSnapshot().sessions.includes(session)) return;
    const revision = ++current.revision;
    setListDisconnectFailure(null);
    try { await controller.disconnect(session.id, { reportError: false }); }
    catch {
      if (current.active && current.revision === revision)
        setListDisconnectFailure({ controller, sessionKey: sessionIdentity(session) });
    }
  };
  const runSessionAction = async (action: 'open' | 'disconnect') => {
    const owner = sessionLife.current;
    const current = () => owner?.active && sessionLife.current === owner && owner.owner === sessionOwner && lifetime.current.active && controller.getSnapshot().status !== 'locked' &&
      controller.getSnapshot().sessions.some(session => sessionIdentity(session) === sessionKey);
    if (!selectedSession || !owner || owner.pending || !current()) return;
    owner.pending = true;
    setSessionFeedback({ owner: sessionOwner, busy: true, error: null });
    try {
      if (action === 'open') {
        await controller.returnToDapp(selectedSession.id, snapshot.revision, () => {
          if (!current()) throw Error('CONTEXT_CHANGED');
        });
      } else await controller.disconnect(selectedSession.id, { reportError: false });
    } catch (cause) {
      if (current()) {
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
        const error = typeof code === 'string' && Object.hasOwn(ERRORS, code) ? code as NativeConnectionError : 'CONNECTION_UNAVAILABLE';
        setSessionFeedback({ owner: sessionOwner, busy: false, error });
      }
    } finally {
      owner.pending = false;
      if (current()) setSessionFeedback(previous => previous?.owner === sessionOwner ? { ...previous, busy: false } : previous);
    }
  };

  const renderPermissions = (methods: readonly string[], owner: object) => <Card style={s.permissionCard}>
    <Text style={s.cardTitle}>{t('mobile.connections.thisAppCan')}</Text>
    {permissionRows(methods).map(({ key, icon }) => <View key={key} style={s.permissionRow}>
      <Icon name={icon} color={colors.blue} size={19} />
      <Text style={s.permissionText}>{t(`mobile.connections.${key}`)}</Text>
    </View>)}
    {methods.length > 0 && <>
      <IdlePressable accessibilityRole="button" accessibilityLabel={t('send.details')}
        accessibilityState={{ expanded: scopeDetails === owner }} onPress={() => setScopeDetails(scopeDetails === owner ? null : owner)} style={s.scopeToggle}>
        <Text style={s.scopeLabel}>{t('send.details')}</Text>
        <Icon name={scopeDetails === owner ? 'chevron-up' : 'chevron-down'} color={colors.blue} size={18} />
      </IdlePressable>
      {scopeDetails === owner && methods.map(method => <Text key={method} style={s.method}>{method}</Text>)}
    </>}
  </Card>;

  if (selectedSession) {
    return <SafeAreaView edges={['top']} style={s.container}><Screen gap={16} scrollResetKey={`session:${selectedSession.id}`} footer={<Button
      title={t('mobile.connections.disconnectAction')} icon="close" variant="secondary"
      disabled={sessionBusy} onPress={() => void runSessionAction('disconnect')} />}>
      <Header title={t('mobile.connections.connectedApp')} onBack={closeSession} />
      <View style={s.hero}>
        <View style={s.appIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text style={s.appInitial}>{appInitial(selectedSession.name)}</Text></View>
        <Text accessibilityRole="header" style={s.heroTitle}>{selectedSession.name}</Text>
        <Text selectable style={s.heroOrigin}>{selectedSession.origin}</Text>
        <Text style={s.connected}>{t('mobile.connections.connected')}</Text>
      </View>
      <Card style={s.facts}>
        <View style={s.fact}><Text style={s.factLabel}>{t('mobile.connections.connectionNetwork')}</Text><Text style={s.factValue}>{selectedSession.networkLabel}</Text></View>
        <View style={[s.fact, s.factBorder]}><Text style={s.factLabel}>{t('mobile.connections.connectionAccount')}</Text><View style={s.factContent}><Text style={s.factValue}>{selectedSession.accountLabel}</Text>{selectedSession.address !== null && mayShowAddress(selectedSession.address) && <Text selectable accessibilityLabel={selectedSession.address} numberOfLines={1} ellipsizeMode="middle" style={s.address}>{selectedSession.address}</Text>}</View></View>
        <View style={[s.fact, s.factBorder]}><Text style={s.factLabel}>{t('settings.permissions')}</Text><View style={s.factContent}>{permissionRows(selectedSession.methods).map(({ key }) => <Text key={key} style={s.factValue}>{t(`mobile.connections.${key}`)}</Text>)}</View></View>
        {selectedSession.receiver && <View style={[s.fact, s.factBorder]}>
          <Text style={s.factLabel}>{t('assetTransfer.recipient')}</Text>
          <View style={s.factContent}>
            <Text style={s.factValue}>{selectedSession.receiver.networkLabel} · {selectedSession.receiver.chainId}</Text>
            <Text selectable style={s.address}>{selectedSession.receiver.sender}</Text>
            <Text style={s.caption}>{selectedSession.receiver.methods.join(' · ')}</Text>
          </View>
        </View>}
        <View style={[s.fact, s.factBorder]}><Text style={s.factLabel}>{t('mobile.connections.expires')}</Text><Text style={s.factValue}>{new Date(selectedSession.expiresAt).toLocaleString(i18n.resolvedLanguage ?? i18n.language)}</Text></View>
      </Card>
      {selectedSession.returnTarget && <Button title={t('mobile.connections.openWebsite')} icon="external" variant="secondary" size="compact"
        disabled={sessionBusy} onPress={() => void runSessionAction('open')} />}
      {sessionBusy && <ActivityIndicator color={colors.blue} />}
      {sessionError && <Notice title={t('mobile.connections.unavailableTitle')} body={t(ERRORS[sessionError])} />}
    </Screen></SafeAreaView>;
  }

  if (scanning && snapshot.connectionsEnabled && !snapshot.connectionSettingsBusy && snapshot.status === 'ready') return <ConnectionQrScanner
    onClose={finishScan} onScan={(uri) => {
      if (!lifetime.current.active || controller.getSnapshot().status !== 'ready' || !controller.getSnapshot().connectionsEnabled || controller.getSnapshot().connectionSettingsBusy) return;
      finishScan();
      setEntryExpired(false);
      invoke(() => controller.pair(uri));
    }} />;

  return <SafeAreaView edges={['top']} style={s.container}><Screen gap={14} scrollResetKey={proposal ? `proposal:${proposal.id}` : 'connections'} footer={proposal ? <View style={s.actions}>
    <Button title={t('buttons.reject')} variant="secondary" style={s.action} onPress={() => invoke(() => controller.reject(proposal.id))} />
    <Button title={snapshot.status === 'approving' ? t('mobile.connections.connecting') : needsPreview ? t('mobile.importAccount.review') : t('buttons.connect')}
      style={s.action} disabled={busy || expired || !canApprove || !selectedAccountId || !snapshot.network}
      onPress={() => {
        if (selectedAccountId && canApprove && snapshot.network && !expired)
          invoke(() => receiver
            ? controller.approve(proposal.id, selectedAccountId, snapshot.network!.id, snapshot.revision, receiver.networkId)
            : controller.approve(proposal.id, selectedAccountId, snapshot.network!.id, snapshot.revision));
      }} />
  </View> : showingDisconnectFailure ? <View accessibilityRole="alert" accessibilityLiveRegion="polite">
    <Notice title={t('mobile.connections.unavailableTitle')} body={t(ERRORS.CONNECTION_UNAVAILABLE)} tone="red" />
  </View> : undefined}>
    <Header title={proposal ? t('connections.connectRequest') : t('mobile.connections.title')} onBack={close} />
    {snapshot.status === 'locked' ? <Notice title={t('mobile.connections.unlockTitle')} body={t('mobile.connections.unlockBody')} /> : <>
      {proposal ? <>
        <View style={s.hero}>
          <View style={s.appIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text style={s.appInitial}>{appInitial(proposal.name)}</Text></View>
          <Text accessibilityRole="header" style={s.heroTitle}>{proposal.name}</Text>
          <Text selectable accessibilityLabel={`${t('mobile.connections.reportedWebsite')}: ${proposal.origin}`} style={s.heroOrigin}>{proposal.origin}</Text>
          {countdown !== null && <View style={s.countdown}><Icon name="clock" size={16} color={colors.muted} /><Text style={s.caption}>{t('mobile.connections.requestExpires', { time: countdown })}</Text></View>}
        </View>
        <Card style={s.verification}><DappSiteStatus verification={proposal.verification} /></Card>
        {snapshot.network && <Card style={s.facts}><View style={s.fact}><View style={s.inlineLabel}><Icon name="globe" size={18} color={colors.blue} /><Text style={s.factLabel}>{t('mobile.connections.connectionNetwork')}</Text></View><Text style={s.factValue}>{snapshot.network.label}</Text></View></Card>}
        <Text style={s.cardTitle}>{t('mobile.connections.account')}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('mobile.connections.account')} style={s.accounts}>
          {snapshot.accounts.map((account) => <IdlePressable key={account.id} accessibilityRole="radio"
            accessibilityLabel={mayShowAddress(account.address) ? `${account.label}, ${account.address}` : account.label} accessibilityState={{ checked: account.id === selectedAccountId, disabled: busy }}
            disabled={busy} onPress={() => { setReceiving(null); setSelection({ owner: proposalOwner, accountId: account.id }); }}
            style={({ pressed }) => [s.account, account.id === selectedAccountId && s.selected, pressed && s.pressed]}>
            <View style={s.accountText}><Text style={s.accountLabel}>{account.label}</Text>
              {mayShowAddress(account.address) && <Text numberOfLines={1} ellipsizeMode="middle" style={s.address}>{account.address}</Text>}</View>
            {account.id === selectedAccountId && <Icon name="check" color={colors.blue} size={20} />}
          </IdlePressable>)}
        </View>
        {selectedPermissions?.frameSender !== undefined && <View style={s.fact}>
          <Text style={s.factLabel}>{t('settings.pqFrameAccount')}</Text>
          <Text selectable style={s.factValue}>{selectedPermissions.frameSender ?? t('mobile.importAccount.review')}</Text>
        </View>}
        {selectedPermissions?.receivers?.map(option => {
          const label = t('assetTransfer.recipient') + ' · ' + option.networkLabel + ' · ' + option.chainId;
          return <Card key={option.networkId} style={s.facts}>
            <View style={s.fact}><Text style={s.factLabel}>{label}</Text>
              <Switch accessibilityLabel={label} disabled={busy} value={receiver === option}
                onValueChange={enabled => setReceiving(enabled && selectedAccountId && snapshot.network
                  ? { owner: proposalOwner, accountId: selectedAccountId, sourceId: snapshot.network.id, networkId: option.networkId }
                  : null)} />
            </View>
            <Text style={s.caption}>{t('mobile.connections.viewAddress')}</Text>
            <Text style={s.caption}>{t('mobile.connections.requestSignatures')} · BridgeRecipient</Text>
            <Text style={s.caption}>{option.methods.join(' · ')}</Text>
            {receiver === option && <Text selectable style={s.factValue}>{option.sender ?? t('mobile.importAccount.review')}</Text>}
          </Card>;
        })}
        {renderPermissions(selectedPermissions?.methods.filter(method => !receiver || method !== 'wallet_changeAccount') ?? [], proposal)}
        {!canApprove && !selectedPermissions?.receivers?.length && proposal.verification.validation !== 'INVALID' && !proposal.verification.isScam && <Notice title={t('mobile.connections.unsupportedTitle')} body={t('mobile.connections.unsupportedBody')} />}
      </> : <Card style={s.card}>
        <View style={s.connectHeading}><Icon name={busy ? 'clock' : 'scan'} size={23} color={colors.blue} />
        <Text style={s.title}>{busy ? t('mobile.connections.waiting') : t('mobile.connections.connectWalletConnect')}</Text></View>
        <Text style={s.body}>{busy ? t('mobile.connections.reviewArrival') : t('mobile.connections.scanOrPaste')}</Text>
        {busy && snapshot.network && <View style={s.fact}><Text style={s.factLabel}>{t('mobile.connections.connectionNetwork')}</Text><Text style={s.factValue}>{snapshot.network.label}</Text></View>}
        {countdown !== null && <View style={s.countdown}><Icon name="clock" size={17} color={colors.muted} /><Text style={s.caption}>{t('mobile.connections.requestExpires', { time: countdown })}</Text></View>}
        {busy ? <><ActivityIndicator color={colors.blue} accessibilityLabel={t('mobile.connections.waitingRequest')} />
          <Button title={t('buttons.cancel')} variant="secondary" size="compact" onPress={() => controller.cancel()} /></>
          : snapshot.status === 'unavailable'
          ? <Button title={t('mobile.connections.tryAgain')} onPress={() => invoke(() => controller.retry())} />
          : !snapshot.connectionsEnabled ? <Text style={s.body}>{t('mobile.connections.connectionsPaused')}</Text>
          : <><Button title={t('mobile.connections.scan')} icon="scan" disabled={!snapshot.network || snapshot.connectionSettingsBusy}
            onPress={() => { lifetime.current.revision++; onScanStarted?.(); setScanning(true); }} />
            <Button title={t('mobile.connections.paste')} icon="copy" variant="secondary" size="compact" disabled={!snapshot.network || snapshot.connectionSettingsBusy} onPress={paste} /></>}
      </Card>}
      {(snapshot.error || clipboardError) && <Notice title={t('mobile.connections.unavailableTitle')}
        body={snapshot.error ? t(ERRORS[snapshot.error]) : t('mobile.connections.clipboard')} />}
      {entryExpired && <Notice title={t('mobile.connections.linkExpiredTitle')} body={t('mobile.connections.linkExpired')} />}
      {snapshot.status === 'ready' && !snapshot.network && <Notice title={t('mobile.connections.chooseNetwork')}
        body={t('mobile.connections.chooseNetworkBody')} />}
    </>}
    {!proposal && <View style={s.sessions}>
      <Text accessibilityRole="header" style={s.sectionTitle}>{t('mobile.connections.activeConnections')}</Text>
      {snapshot.status === 'locked' ? <Text style={s.body}>{t('mobile.connections.unlockBody')}</Text> : snapshot.sessions.length === 0 ? <Card style={s.empty}>
        <Icon name="globe" color={colors.muted} size={24} /><Text style={s.body}>{t('mobile.connections.noActiveConnections')}</Text>
      </Card> : <Card style={s.sessionCard}>{snapshot.sessions.map((session, index) => <View key={session.id} style={[s.sessionRow, index > 0 && s.factBorder]}>
        <IdlePressable accessibilityRole="button" accessibilityLabel={`${session.name}, ${session.origin}, ${session.accountLabel}, ${session.networkLabel}`}
          style={s.sessionOpen} onPress={() => { if (lifetime.current.active && controller.getSnapshot().sessions.includes(session)) { if (sessionLife.current) sessionLife.current.active = false; setSessionSelection({ controller, id: session.id }); } }}>
          <View style={s.sessionIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text style={s.sessionInitial}>{appInitial(session.name)}</Text></View>
          <View style={s.sessionText}><Text style={s.accountLabel}>{session.name}</Text><Text numberOfLines={1} ellipsizeMode="middle" style={s.caption}>{session.origin}</Text><Text style={s.caption}>{session.accountLabel} · {session.networkLabel}</Text></View>
          <Icon name="chevron-right" color={colors.muted} size={18} />
        </IdlePressable>
        <IconButton label={t('mobile.connections.disconnect', { name: session.name })} icon="close"
          onPress={() => void disconnectFromList(session)} />
      </View>)}</Card>}
    </View>}
    {!proposal && snapshot.status !== 'locked' && <Card style={s.settingsCard}>
      <Row title={t('mobile.connections.allowConnections')} subtitle={t('mobile.connections.allowConnectionsBody')} icon="globe" last right={<Switch
        accessibilityLabel={t('mobile.connections.allowConnections')} value={snapshot.connectionsEnabled}
        disabled={snapshot.connectionSettingsBusy || snapshot.status === 'unavailable'} trackColor={{ true: colors.pink }}
        onValueChange={enabled => changeSettings(enabled)} />} />
      {snapshot.sessions.length > 0 && <Button title={t('mobile.connections.disconnectAll')} icon="close" variant="secondary" size="compact"
        disabled={snapshot.connectionSettingsBusy || snapshot.status === 'unavailable'}
        onPress={() => changeSettings()} />}
      {snapshot.connectionSettingsBusy && <ActivityIndicator color={colors.blue} accessibilityLabel={t('mobile.connections.savingConnections')} />}
    </Card>}
  </Screen></SafeAreaView>;
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  card: { gap: 12, padding: 16 },
  settingsCard: { gap: 12, padding: 12 },
  connectHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, fontSize: 18, lineHeight: 25, fontWeight: '600' },
  hero: { alignItems: 'center', gap: 9, paddingVertical: 12 },
  appIcon: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.pink },
  heroTitle: { fontSize: 24, lineHeight: 31, fontWeight: '700', textAlign: 'center' },
  heroOrigin: { fontSize: 14, lineHeight: 21, color: colors.muted, textAlign: 'center' },
  connected: { fontSize: 15, lineHeight: 22, color: colors.green },
  countdown: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  caption: { fontSize: 13, lineHeight: 19, color: colors.muted },
  body: { fontSize: 14, lineHeight: 21, color: colors.muted },
  permissionCard: { padding: 14, gap: 11 },
  cardTitle: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  permissionRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  permissionText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.muted },
  scopeToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  scopeLabel: { fontSize: 13, color: colors.blue },
  method: { fontSize: 12, lineHeight: 18, color: colors.muted },
  facts: { padding: 0, overflow: 'hidden' },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 49 },
  factBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  factLabel: { fontSize: 13, lineHeight: 19, color: colors.muted },
  factValue: { flex: 1, textAlign: 'right', fontSize: 13, lineHeight: 19 },
  factContent: { flex: 1, minWidth: 0, gap: 4, alignItems: 'stretch' },
  inlineLabel: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  verification: { padding: 14, gap: 6 },
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1 },
  accounts: { gap: 8 },
  account: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 14 },
  accountText: { flex: 1, minWidth: 0, gap: 3 },
  accountLabel: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  address: { fontSize: 12, lineHeight: 18, color: colors.muted },
  selected: { borderColor: colors.blue, backgroundColor: colors.raised },
  pressed: { opacity: 0.7 },
  sessions: { gap: 12 },
  empty: { padding: 18, flexDirection: 'row', alignItems: 'center', gap: 12 },
  sessionCard: { padding: 0, overflow: 'hidden' },
  sessionRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 5 },
  sessionOpen: { flex: 1, minWidth: 0, minHeight: 80, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
  sessionIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  appInitial: { fontSize: 24, fontWeight: '600', color: colors.bg },
  sessionInitial: { fontSize: 19, fontWeight: '600', color: colors.blue },
  sessionText: { flex: 1, minWidth: 0, gap: 3 },
  sectionTitle: { fontSize: 18, lineHeight: 25, fontWeight: '600' },
});
