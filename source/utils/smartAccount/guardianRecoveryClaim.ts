import { getAddress } from 'ethers/address';

import {
  encodeEcdsaValidatorInitData,
  getConfiguredAuthenticatorAddress,
  type PaliSmartAccountAuthenticatorSetup,
  type PaliRecoveryTarget,
} from './account.ts';
import {
  captureGuardianRecoveryIntent,
  type GuardianRecoveryIntent,
} from './guardianRecoveryIntent.ts';
import type { GuardianRecoveryApprovalVerification } from './guardianRecoveryLifecycle.ts';

export type GuardianRecoveryReplacement = Readonly<{
  authenticator: Extract<PaliSmartAccountAuthenticatorSetup, { id: 'ecdsa' }>;
  kind: 'ecdsa';
}>;
export type GuardianRecoveryClaim = Readonly<{
  guardian: GuardianRecoveryApprovalVerification;
  intent: GuardianRecoveryIntent;
  readyAt: number;
  replacement: GuardianRecoveryReplacement;
}>;

/** Snapshot public replacement references and bind them to the canonical call. */
export function captureGuardianRecoveryClaim(
  input: GuardianRecoveryClaim
): GuardianRecoveryClaim {
  const intent = captureGuardianRecoveryIntent(input.intent);
  if (
    !input.guardian ||
    !['ecdsa', 'contract'].includes(input.guardian.kind) ||
    !Number.isSafeInteger(input.readyAt) ||
    input.readyAt < 0
  )
    throw new Error('Invalid guardian recovery claim');
  const guardian = Object.freeze({
    kind: input.guardian.kind,
    guardian: getAddress(input.guardian.guardian),
  });
  const source = input.replacement;
  if (source?.kind !== 'ecdsa' || source.authenticator?.id !== 'ecdsa')
    throw new Error('Invalid guardian replacement authenticator');
  const config = source.authenticator.config;
  if (
    !Array.isArray(config?.owners) ||
    config.owners.length !== 1 ||
    (config.threshold ?? 1) !== 1
  )
    throw new Error('Invalid guardian replacement owner');
  const owners = config.owners.map(getAddress);
  Object.freeze(owners);
  const replacement: GuardianRecoveryReplacement = Object.freeze({
    kind: 'ecdsa',
    authenticator: Object.freeze({
      id: 'ecdsa',
      config: Object.freeze({ owners, threshold: 1 }),
    }),
  });
  const target: PaliRecoveryTarget = {
    auth: {
      module: 'ecdsa',
      validator: getConfiguredAuthenticatorAddress(
        intent.operation.chainId,
        'ecdsa'
      ),
      data: encodeEcdsaValidatorInitData(owners, 1),
    },
  };
  captureGuardianRecoveryIntent({ operation: intent.operation, target });
  return Object.freeze({
    guardian,
    intent,
    replacement,
    readyAt: input.readyAt,
  });
}

export function sameGuardianRecoveryClaim(
  left: GuardianRecoveryClaim,
  right: GuardianRecoveryClaim
): boolean {
  return (
    JSON.stringify(captureGuardianRecoveryClaim(left)) ===
    JSON.stringify(captureGuardianRecoveryClaim(right))
  );
}

/** Execution history alone does not establish today's local signing identity. */
export function guardianRecoveryReplacementApplied(
  claim: GuardianRecoveryClaim,
  metadata: import('../../types/network.ts').ISmartAccountMetadata
): boolean {
  const target = claim.intent.target.auth;
  return (
    metadata.chainId === claim.intent.operation.chainId &&
    metadata.isDeployed === true &&
    metadata.auth?.module === target.module &&
    metadata.auth.validator.toLowerCase() === target.validator.toLowerCase() &&
    metadata.auth.data.toLowerCase() === target.data.toLowerCase() &&
    metadata.installedModules?.some(
      (module) =>
        module.type === 'validator' &&
        module.id === target.module &&
        module.address.toLowerCase() === target.validator.toLowerCase()
    ) === true
  );
}
