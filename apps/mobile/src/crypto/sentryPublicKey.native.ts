import { ensureNativeCryptoReady } from '../platform/cryptoBootstrap';
import { createSentryClassicalExecutor } from './sentryClassicalExecutor';
import { createSentryPublicKeyDeriver } from './sentryPublicKeyExecutor.ts';
import type { DeriveSentryPublicKey } from '../custody/sentryKeyManagement';

// All SHRINCS key material goes through the isolated Sentry worker.
export function createNativeSentryPublicKeyDeriver(): DeriveSentryPublicKey {
  let classical: Promise<DeriveSentryPublicKey> | undefined;
  return createSentryPublicKeyDeriver(() => {
    classical ??= ensureNativeCryptoReady().then(async () => {
      const { deriveSentryClassicalPublicKey } = await import(
        '@sidhujag/sysweb3-sentry/classical-public-key'
      );
      return createSentryClassicalExecutor(deriveSentryClassicalPublicKey);
    });
    return classical;
  });
}
