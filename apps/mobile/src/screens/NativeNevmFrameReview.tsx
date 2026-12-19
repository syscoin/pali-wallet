import React, { useCallback, useEffect, useRef } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WalletBackHandler } from '../ui/WalletBackHandler';
import { useNativeTranslation } from '../platform/localization';
import type { NativeConnectionsView, NativeNevmFrameReview } from '../connections/types';
import { Button, Card, colors, Header, Notice, Screen, Text } from '../ui';
import { DappSiteStatus } from './DappSiteStatus';
import { allowsPrivateAuthenticationInterruption } from './privateAuthenticationLifecycle';

export function NativeNevmFrameReviewScreen({ review, controller }: {
  review: NativeNevmFrameReview;
  controller: NativeConnectionsView;
}) {
  const { t } = useNativeTranslation();
  const { id, frame, error, broadcastHash } = review;
  const focused = useRef(true);
  const reject = useCallback(() => {
    focused.current = false;
    void controller.rejectRequest(id).catch(() => undefined);
  }, [controller, id]);
  useEffect(() => {
    const auth = { isAuthenticating: () => controller.isRequestAuthenticating(id) };
    const back = WalletBackHandler.addEventListener('hardwareBackPress', () => { reject(); return true; });
    const state = AppState.addEventListener('change', next => {
      if (next !== 'active' && !allowsPrivateAuthenticationInterruption(auth, next)) reject();
    });
    const blur = AppState.addEventListener('blur', () => {
      focused.current = false;
      if (!allowsPrivateAuthenticationInterruption(auth, 'blur')) reject();
    });
    const focus = AppState.addEventListener('focus', () => { focused.current = true; });
    return () => { back.remove(); state.remove(); blur.remove(); focus.remove(); };
  }, [controller, id, reject]);

  const blocked = !!error || review.busy || review.dispatched || review.needsAccountSwitch;
  const perform = () => {
    if (blocked || AppState.currentState !== 'active' || !focused.current) return;
    void controller.approveRequest(id, review.revision, false).catch(() => undefined);
  };
  const share = review.method !== 'pali_sendFrameTransaction' && review.method !== 'eth_sendTransaction';
  const fault = error === 'DELIVERY_UNCERTAIN'
    ? t(broadcastHash ? 'mobile.infrastructure.unknown' : 'mobile.connections.psbt.deliveryBody')
    : review.advisories.length ? t('blacklist.recipientBlacklisted')
    : t(error === 'BLOCKED_SITE' ? 'mobile.connections.blocked' : 'mobile.dappConsent.dappControlReview.paliCouldNotVerifyThisRequestAsk');

  return <SafeAreaView edges={['top', 'bottom']} style={s.container}><Screen footer={<>
    {!review.dispatched && !error && <Button title={review.busy ? t('mobile.dappConsent.messageReview.pleaseWait')
      : frame?.button ?? t(share ? 'mobile.importAccount.review' : 'mobile.recoveryStatusViews.operation.reviewTransaction')}
      disabled={blocked} onPress={perform} />}
    <Button title={t(review.dispatched || error || broadcastHash ? 'buttons.close' : 'buttons.reject')} variant="secondary" onPress={reject} />
  </>}>
    <Header title={t('settings.pqFrameAccount')} onBack={reject} />
    <Card style={s.card}>
      <Text selectable style={s.origin}>{review.origin}</Text>
      <DappSiteStatus verification={review.verification} />
      <Text>{t('mobile.connections.network', { network: review.networkLabel, chainId: review.chainId })}</Text>
      <Text style={s.label}>{t('mobile.connections.account')}</Text>
      <Text>{review.accountLabel}</Text>
      <Text selectable style={s.address}>{review.address}</Text>
    </Card>
    {frame && <Card style={s.card}>
      <Text accessibilityRole="header" style={s.title}>{frame.title}</Text>
      <Text>{frame.description}</Text>
      {frame.rows.map(({ label, value }, index) => <View key={index}>
        <Text style={s.label}>{label}</Text>
        <Text selectable style={s.address}>{value}</Text>
      </View>)}
    </Card>}
    {error && <Notice title={t(error === 'DELIVERY_UNCERTAIN'
      ? 'mobile.connections.psbt.deliveryTitle' : 'mobile.dappConsent.dappControlReview.requestUnavailable')} body={fault} />}
    {broadcastHash && <Text selectable style={s.address}>{broadcastHash}</Text>}
  </Screen></SafeAreaView>;
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  card: { padding: 20, gap: 12 },
  title: { fontSize: 21, lineHeight: 28, fontWeight: '700' },
  origin: { fontSize: 17, lineHeight: 24, color: colors.blue },
  label: { fontSize: 14, lineHeight: 20, color: colors.muted },
  address: { fontSize: 15, lineHeight: 22 },
});
