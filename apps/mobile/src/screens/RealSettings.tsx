import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DisplayCurrency } from './DisplayCurrency';
import { BalancePrivacySetting } from './BalancePrivacySetting';
import { HelpAbout } from './HelpAbout';
import { WalletUpdatePanel } from './WalletUpdatePanel';
import { NativePreferences } from './NativePreferences';
import { WalletBackupBadge } from './WalletBackupBadge';
import { ActivityNotifications, type NotificationSettingsTarget } from './ActivityNotifications';
import type { NotificationReturn } from '../notifications/permissionReturn';
import { useNativeTranslation } from '../platform/localization';
import { useFiatCurrency } from '../platform/fiatPreferences';
import { nativeActivityNotifications } from '../notifications/service';
import { currencyFlag } from '../../../../source/shared/currencyFlags';
import { PALI_LANGUAGE_OPTIONS } from '../../../../source/shared/languagePolicy';
import type { ShellLeafNavigation } from './RealAppShell';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, colors, Header, Notice, Row, Screen, Text } from '../ui';

export type ActivityResetTarget = Readonly<{
  scope: string;
  networkLabel: string;
  utxo?: boolean;
  reset(assertCurrent: () => void): Promise<void>;
}>;

function ResetActivity({ accountLabel, target, onBack }: {
  accountLabel: string; target: ActivityResetTarget; onBack(): void;
}) {
  const { t } = useNativeTranslation();
  const attempt = useRef(0);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const title = t(target.utxo ? 'settings.clearUtxoActivity' : 'mobile.resetActivity.title');
  useLayoutEffect(() => () => { attempt.current++; }, []);
  const reset = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const captured = ++attempt.current;
    const assertCurrent = () => { if (attempt.current !== captured) throw new Error('CANCELLED'); };
    setBusy(true); setError(false);
    try {
      await target.reset(assertCurrent);
      assertCurrent();
      onBack();
    } catch {
      if (attempt.current === captured) setError(true);
    } finally {
      if (attempt.current === captured) { busyRef.current = false; setBusy(false); }
    }
  };
  return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}><Screen gap={16} footer={<>
    <Button title={busy ? t('mobile.resetActivity.working') : title} variant="danger" disabled={busy} onPress={() => void reset()} />
    <Button title={t('buttons.back')} variant="secondary" onPress={onBack} />
  </>}>
    <Header title={title} subtitle={`${accountLabel} · ${target.networkLabel}`} onBack={onBack} />
    <Notice title={t(target.utxo ? 'mobile.resetActivity.utxoQuestion' : 'mobile.resetActivity.question')} body={t(target.utxo ? 'mobile.resetActivity.utxoDescription' : 'mobile.resetActivity.description')} />
    <Notice title={t('mobile.resetActivity.pendingTitle')} body={t('mobile.resetActivity.pendingBody')} tone="amber" />
    {error && <Notice title={t('mobile.resetActivity.failedTitle')} body={t('mobile.resetActivity.failedBody')} tone="amber" />}
  </Screen></SafeAreaView>;
}

export function RealSettings({ accountLabel, watchOnly, guardianHd, onSecurity, onAutoLock, onConnections, activityReset, notifications, notificationReturn, onLock, onUpdate, onBack, navigation, backupRequired = false, onBackup }: {
  accountLabel: string; watchOnly: boolean; navigation?: ShellLeafNavigation; onSecurity?: () => void; onAutoLock?: () => void; onConnections?: () => void; onLock(): void; onUpdate?(): void; onBack(): void;
  guardianHd?: import('./NativeGuardianHd').GuardianEntry;
  backupRequired?: boolean; onBackup?(): void;
  activityReset?: ActivityResetTarget;
  notifications?: NotificationSettingsTarget;
  notificationReturn?: NotificationReturn | null;
}) {
  const { t, i18n } = useNativeTranslation();
  const currency = useFiatCurrency();
  const selectedLanguage = PALI_LANGUAGE_OPTIONS.find(language => language.value === (i18n.resolvedLanguage ?? i18n.language));
  const notificationState = useSyncExternalStore(nativeActivityNotifications.subscribe, nativeActivityNotifications.getSnapshot, nativeActivityNotifications.getSnapshot);
  const notificationScope = notifications?.scope;
  useEffect(() => { if (notificationScope !== undefined) void nativeActivityNotifications.load().catch(() => undefined); }, [notificationScope]);
  let alertsEnabled: boolean | null = false;
  if (notifications) {
    try {
      notifications.assertCurrent();
      alertsEnabled = notifications.readChoices().some(choice => notificationState.enabledScopeIds.includes(choice.scope.id));
    } catch { alertsEnabled = null; }
  }
  const notificationValue = notificationState.status === 'loading' ? t('buttons.loading')
    : alertsEnabled === null || notificationState.status === 'unavailable' || alertsEnabled && notificationState.permission === 'unknown' ? t('settings.unavailable')
    : t(alertsEnabled && notificationState.permission === 'granted' ? 'components.enabled' : 'components.disabled');
  const currencyValue = currency.status === 'ready' ? `${currencyFlag(currency.currency)} ${currency.currency.toUpperCase()}`
    : t(currency.status === 'loading' ? 'buttons.loading' : 'settings.unavailable');
  const [opened, setOpened] = useState<Readonly<{ leaf: 'guardian-hd' | 'private-zksys' | 'about' | 'updates' | 'currency' | 'activity' | 'language' | 'notifications'; scope?: string }> | null>(null);
  const languageOwner = useRef<typeof opened>(null);
  const notificationsOwner = useRef<typeof opened>(null);
  const returned = useRef<NotificationReturn | null>(null);
  useLayoutEffect(() => {
    let current = true;
    if (notificationReturn && returned.current !== notificationReturn && notifications) {
      void Promise.resolve().then(() => {
        if (!current) return;
        returned.current = notificationReturn;
        const next = { leaf: 'notifications' as const, scope: notifications.scope }; notificationsOwner.current = next; setOpened(next);
      });
    }
    return () => { current = false; };
  }, [notificationReturn, notifications]);
  const guardian = watchOnly ? undefined : guardianHd;
  const leaf = opened?.leaf === 'guardian-hd' && opened.scope !== guardian?.scope ||
    opened?.leaf === 'activity' && opened.scope !== activityReset?.scope || opened?.leaf === 'notifications' && opened.scope !== notifications?.scope ? null : opened?.leaf ?? null;
  const back = () => { notifications?.cancelPermissionReturn?.(); languageOwner.current = null; notificationsOwner.current = null; if (leaf === 'updates' || leaf === 'activity') setOpened({ leaf: 'about' }); else if (leaf) setOpened(null); else onBack(); };
  useLayoutEffect(() => () => { languageOwner.current = null; notificationsOwner.current = null; }, []);
  useLayoutEffect(() => navigation?.registerBack(() => { back(); return true; }));
  useLayoutEffect(() => { navigation?.setImmersive(leaf !== null); return () => navigation?.setImmersive(false); }, [navigation, leaf]);
  const showPrivateFrames = !watchOnly && process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1';
  if (leaf === 'guardian-hd' && guardian) {
    // Load the authenticated host only from an eligible wallet's Settings.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NativeGuardianHd } = require('./NativeGuardianHd') as typeof import('./NativeGuardianHd');
    return <NativeGuardianHd key={guardian.scope} open={guardian.open} onBack={back} />;
  }
  if (leaf === 'private-zksys' && showPrivateFrames) {
    // Release bundles omit the development profile and its host.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PrivateZksysProfile } = require('./PrivateZksysProfile') as typeof import('./PrivateZksysProfile');
    return <PrivateZksysProfile onBack={back} />;
  }
  if (leaf === 'about') return <HelpAbout onBack={back} onUpdates={() => setOpened({ leaf: 'updates' })} onResetActivity={activityReset ? () => setOpened({ leaf: 'activity', scope: activityReset.scope }) : undefined} resetUtxoActivity={activityReset?.utxo} />;
  if (leaf === 'updates') return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
    <Screen footer={<Button title={t('mobile.common.done')} variant="secondary" onPress={back} />}>
      <Header title={t('mobile.generalViews.appUpdates')} onBack={back} /><WalletUpdatePanel allowInstall={watchOnly} onCloseWallet={onUpdate} />
    </Screen></SafeAreaView>;
  if (leaf === 'currency') return <DisplayCurrency onBack={back} />;
  if (leaf === 'language') return <NativePreferences onBack={back} assertCurrent={() => {
    if (languageOwner.current !== opened) throw new Error('CANCELLED');
  }} />;
  if (leaf === 'activity' && activityReset) return <ResetActivity key={activityReset.scope} accountLabel={accountLabel} target={activityReset} onBack={back} />;
  if (leaf === 'notifications' && notifications) return <ActivityNotifications key={notifications.scope} target={{ ...notifications,
    assertCurrent() { if (notificationsOwner.current !== opened) throw Error('CANCELLED'); notifications.assertCurrent(); },
  }} onBack={back} permissionReturn={notificationReturn} />;
  return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}><Screen gap={16} footer={
    <Button title={watchOnly ? t('mobile.settings.hide') : t('mobile.settings.lock')} icon="lock" size="compact" variant="secondary" onPress={onLock} />
  }>
    <Header title={t('mobile.settings.title')} subtitle={accountLabel} onBack={navigation ? undefined : onBack} />
    {backupRequired && onBackup && <WalletBackupBadge onPress={onBackup} />}
    {(guardian || showPrivateFrames || onSecurity || onConnections) && <Card>
      {guardian && <Row title={t('mobile.settings.guardianTitle')} subtitle={t('mobile.settings.guardianSubtitle')}
        icon="shield" dense onPress={() => setOpened({ leaf: 'guardian-hd', scope: guardian.scope })} />}
      {showPrivateFrames && <Row title="zkSYS Frames" subtitle="Private node preview" icon="shield" dense onPress={() => setOpened({ leaf: 'private-zksys' })} />}
      {onSecurity && <Row title={t('mobile.settings.securityTitle')} subtitle={t('mobile.settings.securitySubtitle')} icon="shield" onPress={onSecurity} dense last={!onConnections} />}
      {onConnections && <Row title={t('mobile.tools.connections')} subtitle={t('mobile.tools.connectionsBody')} icon="globe" onPress={onConnections} dense last />}
    </Card>}
    <Card>
      {notifications && <Row title={t('mobile.notifications.title')} subtitle={notificationValue} icon="activity" onPress={() => {
        const next = { leaf: 'notifications' as const, scope: notifications.scope }; notificationsOwner.current = next; setOpened(next);
      }} dense />}
      {watchOnly && onAutoLock && <Row title={t('mobile.viewLock.autoTitle')} subtitle={t('mobile.onboarding.autoWatchHint')} icon="clock" onPress={onAutoLock} dense />}
      {watchOnly && <BalancePrivacySetting />}
      <Row title={t('generalMenu.languages')} subtitle={selectedLanguage ? `${selectedLanguage.flag} ${selectedLanguage.nativeName}` : i18n.language} icon="globe" dense onPress={() => {
        const next = { leaf: 'language' as const }; languageOwner.current = next; setOpened(next);
      }} />
      <Row title={t('mobile.settings.currencyTitle')} subtitle={currencyValue} icon="globe" onPress={() => setOpened({ leaf: 'currency' })} dense />
      <Row title={t('mobile.settings.helpTitle')} subtitle={t('mobile.settings.helpSubtitle')} icon="info" onPress={() => setOpened({ leaf: 'about' })} dense last />
    </Card>
    {watchOnly && <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 20 }}>{t('mobile.settings.watchBody')}</Text>}
    <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 20 }}>{t('mobile.settings.deviceBody')}</Text>
  </Screen></SafeAreaView>;
}
