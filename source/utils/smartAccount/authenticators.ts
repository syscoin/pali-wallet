import { AddressZero, getAddress } from '../ethersV6Compat.ts';
import { toP256PasskeyAuthConfig } from '../passkey/account.ts';
import {
  SLH_DSA_SIGNATURE_LIMIT,
  getSLHDSAKeyId,
} from '../slhDsa/constants.ts';

import {
  encodeEcdsaValidatorInitData,
  encodeSLHDSAValidatorInitData,
  getConfiguredAuthenticatorAddress,
  type PaliAuthConfig,
} from './account.ts';
import { getSmartAccountSlhParameterSet } from './slhDeployment.ts';
import type {
  ISmartAccountMetadata,
  SmartAccountEcdsaConfig,
  SmartAccountP256WebAuthnConfig,
  SmartAccountSLHDSAConfig,
} from '../../types/network.ts';

export type SmartAccountAuthenticatorBuildResult = {
  auth: PaliAuthConfig;
  metadata: Partial<ISmartAccountMetadata>;
};

export const buildECDSAAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: SmartAccountEcdsaConfig;
}): SmartAccountAuthenticatorBuildResult => {
  const validator = getAddress(
    getConfiguredAuthenticatorAddress(chainId, 'ecdsa')
  );
  const owners = config.owners.map((owner) => getAddress(owner));
  if (owners.includes(AddressZero)) throw new Error('Invalid ECDSA owner');
  const data = encodeEcdsaValidatorInitData(owners, config.threshold);
  return {
    auth: { data, module: 'ecdsa', validator },
    metadata: {
      installedModules: [
        {
          address: validator,
          config: { owners, threshold: config.threshold },
          data,
          id: 'ecdsa',
          type: 'validator',
        },
      ],
    },
  };
};

export const buildP256WebAuthnAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: SmartAccountP256WebAuthnConfig;
}): SmartAccountAuthenticatorBuildResult => {
  const auth = toP256PasskeyAuthConfig({
    chainId,
    publicKey: config.publicKey,
  });

  return {
    auth,
    metadata: {
      installedModules: [
        {
          address: getAddress(auth.validator),
          config,
          data: auth.data,
          id: 'p256-webauthn',
          type: 'validator',
        },
      ],
    },
  };
};

export const buildHydratedP256WebAuthnAuthenticator = ({
  chainId,
  publicKey,
}: {
  chainId: number;
  publicKey: SmartAccountP256WebAuthnConfig['publicKey'];
}): SmartAccountAuthenticatorBuildResult =>
  buildP256WebAuthnAuthenticator({
    chainId,
    config: {
      passkeyName: 'P-256 / WebAuthn',
      publicKey,
    },
  });

export const buildSLHDSAAuthenticator = ({
  chainId,
  config,
  validatorAddress,
}: {
  chainId: number;
  config: SmartAccountSLHDSAConfig;
  validatorAddress?: string;
}): SmartAccountAuthenticatorBuildResult => {
  const validator =
    validatorAddress ?? getConfiguredAuthenticatorAddress(chainId, 'slh-dsa');
  if (
    config.parameterSet !== getSmartAccountSlhParameterSet(chainId, validator)
  )
    throw new Error('SLH-DSA key and validator parameter sets disagree');
  const data = encodeSLHDSAValidatorInitData(config);

  return {
    auth: {
      data,
      module: 'slh-dsa',
      validator,
    },
    metadata: {
      installedModules: [
        {
          address: getAddress(validator),
          config,
          data,
          id: 'slh-dsa',
          type: 'validator',
        },
      ],
    },
  };
};

export const buildHydratedSLHDSAAuthenticator = ({
  chainId,
  pkRoot,
  pkSeed,
  validatorAddress,
}: {
  chainId: number;
  pkRoot: string;
  pkSeed: string;
  validatorAddress?: string;
}): SmartAccountAuthenticatorBuildResult => {
  const parameterSet = getSmartAccountSlhParameterSet(
    chainId,
    validatorAddress
  );
  return buildSLHDSAAuthenticator({
    chainId,
    validatorAddress,
    config: {
      keyId: getSLHDSAKeyId({ parameterSet, pkRoot, pkSeed }),
      parameterSet,
      pkRoot,
      pkSeed,
      signatureLimit: SLH_DSA_SIGNATURE_LIMIT,
    },
  });
};
