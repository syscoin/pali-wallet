import { View } from 'react-native';
import { isNativeCredentialPromptActive } from '../platform/credential';
import { useEffect } from 'react';
import { usePrivateFreshSigner } from './usePrivateFreshSigner';
import { installFreshP2mrHost } from './freshP2mrFactory';
export default function FreshP2mrView() {
  const { host, createP2mr } = usePrivateFreshSigner(
    isNativeCredentialPromptActive
  );
  useEffect(() => installFreshP2mrHost(createP2mr), [createP2mr]);
  return host ? (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}
    >
      {host}
    </View>
  ) : null;
}
