import React, { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WalletBackHandler } from '../ui/WalletBackHandler';
import { Button, Card, Header, Screen, Text } from '../ui';
import { useNativeTranslation } from '../platform/localization';
import type { NativeConnectionsSnapshot, NativeConnectionsView } from '../connections/types';

type Props = {
  review: NonNullable<NativeConnectionsSnapshot['pqSignInReview']>;
  controller: Pick<NativeConnectionsView, 'decidePqSignIn'>;
};

export function NativePqSignInReview({ review, controller }: Props) {
  const { t } = useNativeTranslation();
  const [failed, setFailed] = useState(false);
  const decide = useCallback((accept: boolean) => {
    if (review.busy || AppState.currentState !== 'active') return;
    try { controller.decidePqSignIn?.(review.id, review.revision, accept); }
    catch { setFailed(true); }
  }, [controller, review]);
  const reject = useCallback(() => decide(false), [decide]);
  useEffect(() => {
    const back = WalletBackHandler.addEventListener('hardwareBackPress', () => { reject(); return true; });
    return () => back.remove();
  }, [reject]);
  const title = t('mobile.pqSignIn.title', { defaultValue: 'Post-quantum sign-in' });
  return <SafeAreaView style={{ flex: 1 }}>
    <Screen gap={14} footer={<>
      <Button title={review.busy ? t('mobile.security.confirming') : t('mobile.pqSignIn.approve', { defaultValue: 'Approve sign-in' })} disabled={review.busy} onPress={() => decide(true)} />
      <Button title={t('buttons.reject')} variant="secondary" disabled={review.busy} onPress={reject} />
    </>}>
      <Header title={title} onBack={reject} />
      <Card>
        <Text selectable>{review.origin}</Text>
        <Text>{review.networkLabel}</Text>
        <Text selectable>{review.address}</Text>
      </Card>
      <Text>{t('mobile.pqSignIn.publicKey', { defaultValue: 'Signing in reveals your payment spending public key to this site. It does not share your private key, authorize a transaction, or spend funds.' })}</Text>
      {failed && <Text>{t('mobile.pqSignIn.expired', { defaultValue: 'This request is no longer available. Start a new sign-in on the site.' })}</Text>}
    </Screen>
  </SafeAreaView>;
}
