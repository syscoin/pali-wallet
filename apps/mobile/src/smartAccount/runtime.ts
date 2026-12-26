import type { EvmAutoNonceSnapshot } from '../../../../source/shared/evmAutoNonce.ts';
import type { PreparedSmartAccountOperation } from './operation.ts';

// The legacy operation entry point is disabled. Keep the callback types used
// by the remaining keyring adapters until those adapters are retired.
export type NativeSmartPayerAdmission = (
  provider: unknown,
  currentSignedHash?: string,
  admission?: EvmAutoNonceSnapshot,
  signedRaw?: string
) => Promise<void>;

export type NativeSmartOperationPorts = Readonly<{
  assertGuardianPolicy?(signal: AbortSignal, guard: () => void): Promise<void>;
  submitBatch?(
    prepared: PreparedSmartAccountOperation,
    submit: () => Promise<string>
  ): Promise<string>;
}>;
