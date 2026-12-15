import { scanFromURLAsync } from 'expo-camera';
import { File } from 'expo-file-system';
import React from 'react';
import { AppState, View, useWindowDimensions } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import {
  type GuardianQrDisplayProps,
  type GuardianQrInputProps,
  useGuardianQrDisplay,
  useGuardianQrInput,
} from '../../../../source/shared/useGuardianQr';
import { useNativeTranslation } from '../platform/localization';
import { Button, Text } from '../ui';
import { WalletModal } from '../ui/WalletModal';
import { QrScanner } from './QrScanner';

export function GuardianQrDisplay(props: GuardianQrDisplayProps) {
  const page = useGuardianQrDisplay(props);
  const { width, scale } = useWindowDimensions();
  if (!page || AppState.currentState !== 'active') return null;
  // Full parts normally use v21-L (101 modules). At 1×, reserve four modules
  // per side and center whole pixels. SVG includes the quiet zone in its viewBox.
  const size = Math.max(120, Math.min(327, width - 48));
  const body = 101 * Math.floor(size / (101 + 8));
  const margin = (size - body) / 2;
  const quietZone = scale === 1 && body >= 202 && Number.isInteger(margin) && page.frame.length >= 900
    ? margin * size / body
    : 18;
  return (
    <View style={{ alignItems: 'center', gap: 12 }}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={props.label}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <QRCode
            value={page.frame}
            size={size}
            quietZone={quietZone}
            ecl="L"
          />
        </View>
      </View>
      {props.frames.length > 1 && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            width: '100%',
          }}
        >
          <Button
            title={props.previous}
            disabled={!page.index}
            style={{ flex: 1, minWidth: 0 }}
            variant="secondary"
            size="compact"
            onPress={() => page.move(-1)}
          />
          <Text>{page.progress}</Text>
          <Button
            title={props.next}
            disabled={page.index === props.frames.length - 1}
            style={{ flex: 1, minWidth: 0 }}
            variant="secondary"
            size="compact"
            onPress={() => page.move(1)}
          />
        </View>
      )}
    </View>
  );
}

export function GuardianQrInput<T>(props: GuardianQrInputProps<T>) {
  const { t } = useNativeTranslation();
  const { copy } = props;
  const isCurrent = () =>
    AppState.currentState === 'active' && props.isCurrent();
  const input = useGuardianQrInput({ ...props, isCurrent });
  if (!props.isCurrent()) return null;
  if (input.camera)
    return (
      <WalletModal onRequestClose={input.reset}>
        <QrScanner
          onFrame={input.onFrame}
          onClose={input.reset}
          copy={{
            title: copy.title,
            instructions: input.instructions,
            invalidTitle: copy.invalid,
            invalidBody: copy.instructions,
            permission: t('secretQr.cameraPermission'),
            unavailable: t('secretQr.cameraPermission'),
            webUnavailable: input.instructions,
            manualAction: copy.cancel,
          }}
        />
      </WalletModal>
    );
  return (
    <View style={{ gap: 10 }}>
      <Text>{input.instructions}</Text>
      <Button title={copy.camera} icon="scan" disabled={input.busy} onPress={input.scan} />
      {props.handoff && input.resume && (
        <Button
          title={props.handoff.resume}
          disabled={input.busy}
          onPress={input.resume}
        />
      )}
      {/* Opening the system picker can lock the wallet and end a live challenge. */}
      {!props.liveOnly && (
        <Button
          title={copy.images}
          variant="secondary"
          disabled={input.busy}
          onPress={() =>
            void input.images(async (accept) => {
              const files = await File.pickFileAsync({
                multipleFiles: true,
                mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
              });
              if (files.canceled || (!props.handoff && !isCurrent())) return;
              if (files.result.length > 24) throw Error('Too many screenshots');
              for (const file of files.result) {
                if (!props.handoff && !isCurrent()) return;
                if (
                  !/^(?:file|content):\/\//.test(file.uri) ||
                  !file.size ||
                  file.size > 12 * 1024 * 1024
                )
                  throw Error('Invalid QR screenshot');
                const codes = await scanFromURLAsync(file.uri, ['qr']);
                if (codes.length !== 1 || !codes[0]?.data)
                  throw Error('Expected one QR code');
                if (!(await accept(codes[0].data))) return;
              }
            })
          }
        />
      )}
      {!!(input.progress || input.busy) && (
        <Button variant="secondary" title={copy.reset} onPress={input.reset} />
      )}
      <Button variant="quiet" title={copy.cancel} onPress={input.cancel} />
    </View>
  );
}
