import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useNativeTranslation } from '../platform/localization';
import { Button, Card, colors, Text } from '../ui';
import { WalletModal } from '../ui/WalletModal';

export function NativeP2MRSigningProgress({ onBack }: { onBack(): void }) {
  const { t } = useNativeTranslation();
  return <WalletModal transparent animationType="fade" onRequestClose={() => undefined}>
    <View style={s.overlay}>
      <Card style={s.panel}>
        <ActivityIndicator color={colors.blue} />
        <Text accessibilityRole="header" accessibilityLiveRegion="polite">{t('settings.slhDsaSigningInProgress')}</Text>
        <Text style={s.description}>{t('settings.slhDsaSigningOverlayDescription')}</Text>
        <Button variant="secondary" title={t('buttons.back')} onPress={onBack} />
      </Card>
    </View>
  </WalletModal>;
}
const s = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0, 0, 0, 0.65)' },
  panel: { gap: 14, padding: 20 },
  description: { color: colors.muted },
});
