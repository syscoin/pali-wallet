import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import {
  getRequestedSmartAccountAuthenticator,
  projectSmartAccountPreparationResult,
  resolveSmartAccountPreparationTarget,
  SmartAccountPreparationError,
  type SmartAccountPreparationEcdsaConfig,
  type SmartAccountPreparationRequest,
} from '../../shared/smartAccountPreparation.ts';
import { useSmartAccountFeeConfirmation } from '../Settings/SmartAccountFeeConfirmation';
import { DropdownArrowSvg, LoadingSvg } from 'components/Icon/Icon';
import { Button, Card, Icon } from 'components/index';
import { PqOperationStatus } from 'components/Loading';
import { ToastActionFooter } from 'components/ToastActionFooter';
import { useQueryData } from 'hooks/index';
import { useController } from 'hooks/useController';
import { RootState } from 'state/store';
import {
  IKeyringAccountState,
  ISmartAccountMetadata,
  KeyringAccountType,
  SmartAccountValidatorModule,
} from 'types/network';
import type { IPasskeyCredentialProfile } from 'types/network';
import { dispatchBackgroundEvent } from 'utils/browser';
import { getAddress } from 'utils/ethersV6Compat';
import {
  bytesToHex,
  clearPendingCreationPasskey,
  createPasskeyCredential,
  getPendingCreationPasskey,
  passkeyRegistrationToProfile,
  setActivePasskeyRecord,
  setPendingCreationPasskey,
  setPendingPasskeyRecord,
  signP256WebAuthnActionHash,
} from 'utils/passkey';
import { encodeP256WebAuthnAuthData } from 'utils/passkey/account';
import { SLH_DSA_SIGNATURE_LIMIT } from 'utils/slhDsa';
import type { SLHDSAParameterSet } from 'utils/slhDsa/types';
import {
  encodeEcdsaValidatorInitData,
  encodeInstallValidatorModuleCall,
  encodeRotateValidatorModuleCall,
  encodeSLHDSAValidatorInitData,
  encodeUninstallValidatorModuleCall,
  getPaliModuleAddress,
  getSmartAccountLocalOwnerContexts,
  isSLHDSAOffscreenSignerSupported,
  signAndSubmitSmartAccountExecutions,
} from 'utils/smartAccount';
import { getSmartAccountSlhParameterSet } from 'utils/smartAccount/slhDeployment';

type PreparedAuthenticator = {
  auth: {
    data: string;
    module: SmartAccountValidatorModule['id'];
    validator: string;
  };
  module: SmartAccountValidatorModule;
  // Set when a wallet-managed passkey backs the authenticator; used to promote
  // the pending credential record once the account is fully set up.
  passkeyProfile?: IPasskeyCredentialProfile;
};

type PreparationProgress = {
  account?: IKeyringAccountState;
  busy?: boolean;
  completed?: boolean;
  outerConfirmed?: boolean;
  registered?: boolean;
  requested?: PreparedAuthenticator;
  scope: string;
  submitting?: boolean;
};

const displayNameForAuthenticator = (
  id: string | undefined,
  t: (key: string) => string
) => {
  switch (id) {
    case 'p256-webauthn':
      return t('settings.passkeyAuthenticator');
    case 'ecdsa':
      return t('settings.ecdsaAuthenticator');
    case 'slh-dsa':
      return 'SLH-DSA';
    case 'composite':
      return t('settings.compositeAuthenticator');
    default:
      return id || t('settings.passkeyAuthenticator');
  }
};

const getRequestedAuthenticator = (
  request: SmartAccountPreparationRequest
): { config?: any; id: string } =>
  getRequestedSmartAccountAuthenticator(request) as {
    config?: any;
    id: string;
  };

const hasP256Config = (config: any) =>
  Boolean(
    config?.credentialIdHash && config?.publicKey?.x && config?.publicKey?.y
  );

const sameAddress = (left?: string, right?: string) => {
  try {
    return Boolean(left && right && getAddress(left) === getAddress(right));
  } catch {
    return false;
  }
};

const hasRequestedValidator = (
  metadata: ISmartAccountMetadata,
  requested: PreparedAuthenticator,
  bootstrap: IKeyringAccountState['smartAccount'],
  chainId: number
) => {
  const installed = metadata?.installedModules?.find(
    (module) =>
      module.type === 'validator' &&
      module.id === requested.module.id &&
      sameAddress(module.address, requested.auth.validator)
  );
  const bootstrapValidator = bootstrap?.installedModules?.find(
    (module) => module.type === 'validator' && module.id === 'ecdsa'
  );
  if (
    !metadata?.isDeployed ||
    metadata.chainId !== chainId ||
    (metadata.auth?.module || metadata.auth?.scheme) !== requested.module.id ||
    !sameAddress(metadata.auth?.validator, requested.auth.validator) ||
    !installed?.data ||
    metadata.auth?.data?.toLowerCase() !== installed.data.toLowerCase() ||
    (bootstrapValidator &&
      !sameAddress(bootstrapValidator.address, requested.auth.validator) &&
      metadata.installedModules?.some(
        (module) =>
          module.type === 'validator' &&
          sameAddress(module.address, bootstrapValidator.address)
      ))
  )
    return false;
  if (installed.id === 'ecdsa' && requested.module.id === 'ecdsa') {
    const owners = (values: string[]) =>
      values
        .map((owner) => getAddress(owner).toLowerCase())
        .sort()
        .join(',');
    return (
      installed.config.threshold === requested.module.config.threshold &&
      owners(installed.config.owners) === owners(requested.module.config.owners)
    );
  }
  return (
    metadata.auth?.data?.toLowerCase() === requested.auth.data.toLowerCase()
  );
};

const isNativeGasRequiredError = (error: unknown) =>
  String((error as { message?: string })?.message || error).includes(
    'PALI_NATIVE_GAS_REQUIRED'
  );

const localAccountCandidates = (
  accounts: RootState['vault']['accounts']
): Array<{
  account: IKeyringAccountState;
  id: number;
  type: KeyringAccountType;
}> =>
  [
    KeyringAccountType.HDAccount,
    KeyringAccountType.Imported,
    KeyringAccountType.Ledger,
    KeyringAccountType.Trezor,
  ].flatMap((type) =>
    Object.values(accounts[type] || {}).map((account: any) => ({
      account,
      id: account.id,
      type,
    }))
  );

// Resolves the wallet-managed passkey for a new smart account. A credential
// minted by a previous interrupted attempt is recorded in the pending-creation
// slot; it is reused (after proving the user still holds it) instead of
// minting a duplicate passkey on every retry.
const resolveWalletCreationPasskey = async (
  label: string,
  persistenceError: string
): Promise<IPasskeyCredentialProfile> => {
  const pending = getPendingCreationPasskey();
  if (pending?.profile?.credentialId && pending.profile.passkeyName === label) {
    try {
      const possession = await signP256WebAuthnActionHash({
        actionHash: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
        credentialId: pending.profile.credentialId,
        expectedCredentialIdHash: pending.profile.credentialIdHash,
        expectedPublicKey: pending.profile.publicKey,
      });
      return {
        ...pending.profile,
        ...(possession.backupStatus
          ? { backupStatus: possession.backupStatus }
          : {}),
      };
    } catch {
      // A cancelled assertion does not prove the credential is unused. Keep
      // it in the credential manager even if a fresh credential is created.
    }
  }

  const credential = await createPasskeyCredential({
    accountName: label,
    challengeHex: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
    userDisplayName: label,
  });
  const profile = passkeyRegistrationToProfile(credential, label);
  // Persist before any on-chain step so a failed flow retries with the same
  // credential instead of orphaning it and minting another.
  if (!setPendingCreationPasskey(profile)) {
    throw new Error(persistenceError);
  }
  return profile;
};

const normalizeP256Authenticator = async ({
  chainId,
  label,
  persistenceError,
}: {
  chainId: number;
  label: string;
  persistenceError: string;
}): Promise<PreparedAuthenticator> => {
  const passkeyProfile = await resolveWalletCreationPasskey(
    label,
    persistenceError
  );
  const resolvedConfig = {
    backupStatus: passkeyProfile?.backupStatus,
    credentialId: passkeyProfile?.credentialId,
    credentialIdHash: passkeyProfile?.credentialIdHash,
    passkeyName: label,
    publicKey: passkeyProfile?.publicKey,
  };
  const validator = getPaliModuleAddress(chainId, 'p256-webauthn');
  const data = encodeP256WebAuthnAuthData(resolvedConfig.publicKey);

  return {
    auth: {
      data,
      module: 'p256-webauthn',
      validator,
    },
    module: {
      address: getAddress(validator),
      config: resolvedConfig,
      data,
      id: 'p256-webauthn',
      type: 'validator',
    },
    passkeyProfile,
  };
};

const normalizeEcdsaAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: SmartAccountPreparationEcdsaConfig | undefined;
}): PreparedAuthenticator | undefined => {
  if (!config) return undefined;
  const normalizedOwners = [...config.owners];
  const { threshold } = config;
  const validator = getPaliModuleAddress(chainId, 'ecdsa');
  const data = encodeEcdsaValidatorInitData(normalizedOwners, threshold);

  return {
    auth: {
      data,
      module: 'ecdsa',
      validator,
    },
    module: {
      address: getAddress(validator),
      config: {
        owners: normalizedOwners,
        threshold,
      },
      data,
      id: 'ecdsa',
      type: 'validator',
    },
  };
};

const normalizeSLHDSAAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: {
    keyId: string;
    parameterSet: SLHDSAParameterSet;
    pkRoot: string;
    pkSeed: string;
    signatureLimit?: number;
  };
}): PreparedAuthenticator => {
  const validator = getPaliModuleAddress(chainId, 'slh-dsa');
  if (
    getSmartAccountSlhParameterSet(chainId, validator) !== config.parameterSet
  )
    throw new Error('SLH-DSA signer does not match the configured validator');
  const data = encodeSLHDSAValidatorInitData({
    pkRoot: config.pkRoot,
    pkSeed: config.pkSeed,
  });

  return {
    auth: {
      data,
      module: 'slh-dsa',
      validator,
    },
    module: {
      address: getAddress(validator),
      config: {
        keyId: config.keyId,
        parameterSet: config.parameterSet,
        pkRoot: config.pkRoot,
        pkSeed: config.pkSeed,
        signatureLimit: config.signatureLimit || SLH_DSA_SIGNATURE_LIMIT,
      },
      data,
      id: 'slh-dsa',
      type: 'validator',
    },
  };
};

export const PrepareSmartAccount = () => {
  const { t } = useTranslation();
  const { controllerEmitter, handleWalletLockedError } = useController();
  const queryData = useQueryData() as {
    approvalId?: string;
    eventName?: string;
    host?: string;
    request?: SmartAccountPreparationRequest;
  };
  const { accounts, activeNetwork } = useSelector(
    (state: RootState) => state.vault
  );
  const [loading, setLoading] = useState(false);
  const [creationStep, setCreationStep] = useState<
    'credential' | 'deploying' | 'idle' | 'installing' | 'saving'
  >('idle');
  const [error, setError] = useState<string | null>(null);
  const [externalEcdsaAcknowledged, setExternalEcdsaAcknowledged] =
    useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const host = queryData.host || '';
  const eventName = queryData.eventName || 'wallet_prepareSmartAccount';
  const request = queryData.request || {};
  const scope = JSON.stringify([
    host,
    eventName,
    queryData.approvalId,
    request,
    activeNetwork.kind,
    activeNetwork.chainId,
    activeNetwork.url,
    activeNetwork.apiUrl,
    accounts.HDAccount?.[0]?.xpub || accounts.HDAccount?.[0]?.address,
  ]);
  const { forExecution, feeConfirmation } =
    useSmartAccountFeeConfirmation(scope);
  const progressRef = useRef<PreparationProgress>();
  if (progressRef.current?.scope !== scope) progressRef.current = { scope };
  useEffect(() => {
    const progress = (progressRef.current ||= { scope });
    setLoading(false);
    setCreationStep('idle');
    setError(null);
    setExternalEcdsaAcknowledged(false);
    return () => {
      if (progressRef.current === progress) progressRef.current = undefined;
    };
  }, [scope]);
  const label = request.label || `${host || 'Pali'} Smart Account`;
  const requestedAuthenticator = useMemo(
    () => getRequestedAuthenticator(request),
    [request]
  );
  const authenticatorLabel = displayNameForAuthenticator(
    requestedAuthenticator.id,
    t
  );
  const isRequestedSLHDSA = requestedAuthenticator.id === 'slh-dsa';
  const hasExternalPasskey =
    requestedAuthenticator.id === 'p256-webauthn' &&
    requestedAuthenticator.config !== undefined &&
    requestedAuthenticator.config !== null;
  const createsWalletPasskey =
    requestedAuthenticator.id === 'p256-webauthn' &&
    !hasP256Config(requestedAuthenticator.config);
  const externalEcdsaOwners = useMemo(() => {
    if (requestedAuthenticator.id !== 'ecdsa') {
      return [];
    }
    const owners = requestedAuthenticator.config?.owners;
    if (!Array.isArray(owners)) {
      return [];
    }

    return owners
      .map((owner: string) => {
        try {
          return getAddress(owner);
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .filter(
        (owner: string) =>
          !localAccountCandidates(accounts).some(({ account }) =>
            sameAddress(account.address, owner)
          )
      );
  }, [accounts, requestedAuthenticator]);
  const hasExternalEcdsaOwners = externalEcdsaOwners.length > 0;

  const findLocalOwner = useCallback(
    (address: string) =>
      localAccountCandidates(accounts).find(({ account }) =>
        sameAddress(account.address, address)
      ),
    [accounts]
  );

  const replaceRequestedValidator = useCallback(
    async ({
      account,
      bootstrapMetadata,
      onBeforeSubmit,
      assertCurrent,
      requested,
    }: {
      account: IKeyringAccountState;
      assertCurrent(): void;
      bootstrapMetadata: any;
      onBeforeSubmit: () => Promise<void>;
      requested: PreparedAuthenticator;
    }) => {
      const bootstrapValidator = bootstrapMetadata.installedModules?.find(
        (module: SmartAccountValidatorModule) => module.id === 'ecdsa'
      ) as Extract<SmartAccountValidatorModule, { id: 'ecdsa' }> | undefined;
      const bootstrapOwner = bootstrapValidator?.config.owners[0];
      const localOwner = bootstrapOwner
        ? findLocalOwner(bootstrapOwner)
        : undefined;
      if (!bootstrapValidator || !bootstrapOwner || !localOwner) {
        throw new Error(t('connections.smartAccountLocalOwnerRequired'));
      }

      const replacesSameValidatorModule = sameAddress(
        bootstrapValidator.address,
        requested.auth.validator
      );
      // Re-keying the bootstrap validator module must go through the account's
      // atomic rotateValidator: a plain uninstall of the active validator is
      // rejected by the account, and installing an installed module reverts.
      const rotateExecution = {
        data: encodeRotateValidatorModuleCall(
          requested.auth.validator,
          requested.auth.data
        ),
        target: account.address,
        value: '0x0',
      };
      const installExecution = {
        data: encodeInstallValidatorModuleCall(
          requested.auth.validator,
          requested.auth.data
        ),
        target: account.address,
        value: '0x0',
      };
      const uninstallBootstrapExecution = {
        data: encodeUninstallValidatorModuleCall(bootstrapValidator.address),
        target: account.address,
        value: '0x0',
      };

      await signAndSubmitSmartAccountExecutions({
        accountAddress: account.address,
        accountId: account.id,
        authenticatorContexts: {
          ecdsa: {
            localOwners: [
              {
                address: getAddress(localOwner.account.address),
                id: localOwner.id,
                type: localOwner.type,
              },
            ],
            signActionHash: ({ executionContextId, owner }) => {
              if (!executionContextId)
                throw new Error('Prepared Smart account operation is required');
              return controllerEmitter(
                ['wallet', 'signSmartAccountPreparedOwner'],
                [executionContextId, { id: owner.id, type: owner.type }],
                300000
              ) as Promise<string>;
            },
          },
        },
        controllerEmitter,
        feeConsent: forExecution({
          account: account.address,
          smartAccount: account.address,
          chainId: activeNetwork.chainId,
          symbol: activeNetwork.currency,
          label: t('connections.prepareSmartAccountTitle'),
          assertCurrent,
        }),
        onBeforeAuthentication: assertCurrent,
        onBeforeSubmit,
        executions: replacesSameValidatorModule
          ? [rotateExecution]
          : [installExecution, uninstallBootstrapExecution],
        skipRapidPolling: true,
        smartAccount: bootstrapMetadata,
        waitForConfirmation: true,
      });
    },
    [
      controllerEmitter,
      findLocalOwner,
      forExecution,
      activeNetwork.chainId,
      activeNetwork.currency,
      t,
    ]
  );

  const approve = useCallback(async () => {
    const progress = progressRef.current;
    if (
      !progress ||
      progress.scope !== scope ||
      progress.busy ||
      progress.completed ||
      progress.submitting
    )
      return;
    const isCurrent = () => progressRef.current === progress;
    progress.busy = true;
    setLoading(true);
    setError(null);

    try {
      setCreationStep('credential');

      const target = resolveSmartAccountPreparationTarget(
        requestedAuthenticator,
        {
          slhDsaSupported:
            requestedAuthenticator.id === 'slh-dsa' &&
            isSLHDSAOffscreenSignerSupported(),
        }
      );

      let { account, requested } = progress;
      // A successful allocation is durable. A later read/gas failure must not
      // move the user's retry (or newly supplied gas) to another address.
      if (!account) {
        requested =
          target.id === 'p256-webauthn'
            ? await normalizeP256Authenticator({
                chainId: activeNetwork.chainId,
                label,
                persistenceError: t(
                  'connections.smartAccountPasskeySaveFailed'
                ),
              })
            : target.id === 'ecdsa'
            ? normalizeEcdsaAuthenticator({
                chainId: activeNetwork.chainId,
                config: target.config,
              })
            : undefined;

        if (hasExternalEcdsaOwners && !externalEcdsaAcknowledged) {
          throw new Error(
            t('connections.prepareSmartAccountExternalEcdsaRequired')
          );
        }

        if (!isCurrent()) return;
        setCreationStep('deploying');
        account = (await controllerEmitter(
          ['wallet', 'createSmartAccount'],
          [{ label }],
          300000
        )) as IKeyringAccountState;
        if (!isCurrent()) return;
        progress.account = account;
        progress.requested = requested;
      }
      const bootstrapMetadata = account.smartAccount;
      if (!bootstrapMetadata) {
        throw new Error(t('connections.smartAccountPrepareFailed'));
      }

      // Save the public credential under its account before any installation.
      // An ambiguous submission or failed hydration must remain recoverable.
      if (
        !progress.outerConfirmed &&
        requested?.passkeyProfile &&
        !setPendingPasskeyRecord(account.address, requested.passkeyProfile)
      ) {
        throw new Error(t('connections.smartAccountPasskeySaveFailed'));
      }

      await controllerEmitter(
        ['wallet', 'setAccount'],
        [account.id, KeyringAccountType.SmartAccount, true, account.address]
      );
      if (!isCurrent()) return;

      if (requestedAuthenticator.id === 'slh-dsa' && !requested) {
        setCreationStep('credential');
        const config = (await controllerEmitter(
          ['wallet', 'provisionSLHDSASmartAccountValidator'],
          [{ accountId: account.id }],
          600000
        )) as Parameters<typeof normalizeSLHDSAAuthenticator>[0]['config'];
        if (!isCurrent()) return;
        requested = normalizeSLHDSAAuthenticator({
          chainId: activeNetwork.chainId,
          config,
        });
        progress.requested = requested;
      }

      if (!requested) {
        await controllerEmitter(
          ['dapp', 'connect'],
          [
            {
              accountId: account.id,
              accountType: KeyringAccountType.SmartAccount,
              chain: 'ethereum',
              chainId: activeNetwork.chainId,
              date: Date.now(),
              host,
            },
            {
              address: account.address,
              xpub: account.xpub,
              network: {
                kind: activeNetwork.kind,
                chainId: activeNetwork.chainId,
                url: activeNetwork.url,
                slip44: activeNetwork.slip44,
              },
            },
          ]
        );
        if (!isCurrent()) return;

        progress.completed = true;
        dispatchBackgroundEvent(
          `${eventName}.${host}`,
          projectSmartAccountPreparationResult(
            account.address,
            activeNetwork.chainId
          )
        );
        window.close();
        return;
      }

      if (!progress.outerConfirmed) {
        setCreationStep('deploying');
        if (!progress.registered) {
          // Initial fee consent and authenticators run before the financial
          // submission boundary below marks an outcome as potentially unknown.
          if (!bootstrapMetadata.isDeployed)
            await signAndSubmitSmartAccountExecutions({
              accountAddress: account.address,
              accountId: account.id,
              authenticatorContexts: getSmartAccountLocalOwnerContexts({
                accounts,
                controllerEmitter,
              }),
              controllerEmitter,
              executions: [
                { target: account.address, data: '0x', value: '0x0' },
              ],
              smartAccount: bootstrapMetadata,
              onBeforeAuthentication: () => {
                if (!isCurrent())
                  throw new Error('PALI_TRANSACTION_CONTEXT_CHANGED');
              },
              onPrepared: () => {
                if (!isCurrent())
                  throw new Error('PALI_TRANSACTION_CONTEXT_CHANGED');
              },
              onBeforeSubmit: async () => {
                if (!isCurrent())
                  throw Object.assign(
                    new Error('PALI_TRANSACTION_CONTEXT_CHANGED'),
                    { transactionNotBroadcast: true }
                  );
                progress.submitting = true;
              },
              feeConsent: forExecution({
                account: account.address,
                smartAccount: account.address,
                chainId: activeNetwork.chainId,
                symbol: activeNetwork.currency,
                label: t('connections.prepareSmartAccountTitle'),
                assertCurrent: () => {
                  if (!isCurrent())
                    throw new Error('PALI_TRANSACTION_CONTEXT_CHANGED');
                },
              }),
              skipRapidPolling: true,
              waitForConfirmation: true,
            });
          progress.registered = true;
          progress.submitting = false;
          if (!isCurrent()) return;
        }
        const gasStatus = (await controllerEmitter(
          ['wallet', 'getSmartAccountNativeGasStatus'],
          [{ accountId: account.id }],
          300000
        )) as { hasNativeGas: boolean; hasZkSysGasTankGas?: boolean };
        if (!isCurrent()) return;
        if (!gasStatus.hasNativeGas && !gasStatus.hasZkSysGasTankGas) {
          throw new Error('PALI_NATIVE_GAS_REQUIRED');
        }

        setCreationStep('installing');
        await replaceRequestedValidator({
          account,
          bootstrapMetadata,
          requested,
          assertCurrent: () => {
            if (!isCurrent())
              throw new Error('PALI_TRANSACTION_CONTEXT_CHANGED');
          },
          onBeforeSubmit: async () => {
            if (!isCurrent())
              throw Object.assign(
                new Error(t('connections.smartAccountPrepareFailed')),
                {
                  transactionNotBroadcast: true,
                }
              );
            progress.submitting = true;
          },
        });
        // An outer receipt prevents resubmission, but cannot prove that its
        // inner validator change succeeded. Retries below only read adoption.
        progress.outerConfirmed = true;
        progress.submitting = false;
        if (!isCurrent()) return;
      }
      setCreationStep('saving');
      const hydrated = (await controllerEmitter(
        ['wallet', 'hydrateSmartAccount'],
        [account.id],
        300000
      )) as ISmartAccountMetadata;
      if (!isCurrent()) return;
      if (
        !hasRequestedValidator(
          hydrated,
          requested,
          bootstrapMetadata,
          activeNetwork.chainId
        )
      )
        throw new Error(t('connections.smartAccountPrepareFailed'));
      if (requested.passkeyProfile) {
        // Fresh chain metadata proves adoption before the credential is active.
        if (
          !setActivePasskeyRecord(account.address, requested.passkeyProfile)
        ) {
          throw new Error(t('connections.smartAccountPasskeySaveFailed'));
        }
        clearPendingCreationPasskey(requested.passkeyProfile.credentialId);
      }
      await controllerEmitter(
        ['dapp', 'connect'],
        [
          {
            accountId: account.id,
            accountType: KeyringAccountType.SmartAccount,
            chain: 'ethereum',
            chainId: activeNetwork.chainId,
            date: Date.now(),
            host,
          },
          {
            address: account.address,
            xpub: account.xpub,
            network: {
              kind: activeNetwork.kind,
              chainId: activeNetwork.chainId,
              url: activeNetwork.url,
              slip44: activeNetwork.slip44,
            },
          },
        ]
      );
      if (!isCurrent()) return;

      progress.completed = true;
      dispatchBackgroundEvent(
        `${eventName}.${host}`,
        projectSmartAccountPreparationResult(
          account.address,
          activeNetwork.chainId,
          requested.auth.validator
        )
      );
      window.close();
    } catch (err: any) {
      if (!isCurrent()) return;
      if (err?.transactionNotBroadcast === true) progress.submitting = false;
      const wasHandled = handleWalletLockedError(err);
      if (!wasHandled) {
        setError(
          progress.submitting
            ? t('transactions.replay.unknown')
            : isNativeGasRequiredError(err)
            ? t('send.insufficientFundsForGas')
            : err instanceof SmartAccountPreparationError
            ? t(
                err.code === 'COMPOSITE_UNSUPPORTED'
                  ? 'connections.smartAccountCompositeUnsupported'
                  : err.code === 'EXTERNAL_PASSKEY_UNSUPPORTED'
                  ? 'connections.smartAccountExternalPasskeyUnsupported'
                  : 'connections.smartAccountPrepareFailed'
              )
            : err?.message || t('connections.smartAccountPrepareFailed')
        );
      }
    } finally {
      progress.busy = false;
      if (isCurrent()) {
        setLoading(false);
        setCreationStep('idle');
      }
    }
  }, [
    activeNetwork.chainId,
    controllerEmitter,
    eventName,
    externalEcdsaAcknowledged,
    handleWalletLockedError,
    hasExternalEcdsaOwners,
    hasExternalPasskey,
    host,
    label,
    replaceRequestedValidator,
    forExecution,
    requestedAuthenticator,
    scope,
    t,
  ]);

  return (
    <div className="flex h-full w-full flex-col">
      {feeConfirmation}
      <div className="remove-scrollbar flex-1 overflow-y-auto">
        <div className="border-b border-brand-gray300 px-6 py-6 text-center">
          <h3 className="mb-2 text-xs uppercase tracking-wider text-brand-graylight">
            {t('connections.prepareSmartAccountTitle')}
          </h3>
          <div className="flex items-center justify-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-brand-royalblue to-brand-deepPurple">
              <Icon name="link" className="text-white" size={16} />
            </div>
            <p className="text-lg font-medium text-brand-white">{host}</p>
          </div>
          <p className="mt-3 text-xs text-brand-graylight">
            {t('connections.prepareSmartAccountDescription')}
          </p>
        </div>

        <div className="space-y-3 px-6 py-6">
          <div className="rounded-lg bg-alpha-whiteAlpha100 p-4 text-xs text-brand-graylight">
            <p className="font-medium text-white">{label}</p>
            <p className="mt-1">
              {t('connections.prepareSmartAccountNetwork', {
                chainId: activeNetwork.chainId,
              })}
            </p>
            <p className="mt-1">
              {t('connections.prepareSmartAccountAuthenticator', {
                authenticator: authenticatorLabel,
              })}
            </p>
          </div>

          {(requestedAuthenticator.id !== 'ecdsa' || createsWalletPasskey) && (
            <div className="flex items-start gap-3 rounded-lg bg-alpha-whiteAlpha100 p-4 text-left">
              <Icon
                name="Info"
                isSvg
                className="mt-0.5 flex-shrink-0"
                size={16}
              />
              <div className="space-y-1.5 text-xs text-brand-graylight">
                {requestedAuthenticator.id !== 'ecdsa' && (
                  <p>{t('connections.prepareSmartAccountInstallHint')}</p>
                )}
                {createsWalletPasskey && (
                  <p>{t('connections.prepareSmartAccountPasskeyHint')}</p>
                )}
              </div>
            </div>
          )}

          {hasExternalEcdsaOwners && (
            <Card type="info">
              <div className="space-y-3 text-left text-sm font-normal text-brand-yellowInfo">
                <p>
                  {t('connections.prepareSmartAccountExternalEcdsaWarning')}
                </p>
                <div className="space-y-1 break-all text-xs text-brand-graylight">
                  {externalEcdsaOwners.map((owner) => (
                    <p key={owner}>{owner}</p>
                  ))}
                </div>
                <label className="flex items-start gap-2 text-xs text-brand-white">
                  <input
                    type="checkbox"
                    checked={externalEcdsaAcknowledged}
                    disabled={loading}
                    onChange={(event) =>
                      setExternalEcdsaAcknowledged(event.target.checked)
                    }
                  />
                  <span>
                    {t('connections.prepareSmartAccountExternalEcdsaConfirm')}
                  </span>
                </label>
              </div>
            </Card>
          )}

          <button
            type="button"
            className="flex w-full items-center justify-between rounded-md border border-alpha-whiteAlpha300 p-3 text-left text-xs hover:bg-brand-blue500 hover:bg-opacity-20"
            disabled={loading}
            onClick={() => setShowDetails(!showDetails)}
          >
            <span className="font-medium text-white">
              {showDetails
                ? t('settings.hideDetails')
                : t('settings.showDetails')}
            </span>
            <DropdownArrowSvg
              isOpen={showDetails}
              className="text-brand-blue500"
            />
          </button>

          {showDetails && (
            <div className="space-y-2 rounded-md border border-alpha-whiteAlpha300 bg-bkg-2 p-3 text-xs text-brand-graylight">
              <p>{t('connections.prepareSmartAccountDetailsKnownSigner')}</p>
              <p>{t('connections.prepareSmartAccountDetailsPasskey')}</p>
            </div>
          )}

          {(error || hasExternalPasskey) && (
            <Card type="error">
              <p className="text-left text-sm font-normal">
                {error ||
                  t('connections.smartAccountExternalPasskeyUnsupported')}
              </p>
            </Card>
          )}
        </div>

        <div className="pb-32" />
      </div>

      <ToastActionFooter className="fixed bottom-0 left-0 right-0 z-50 border-t border-brand-gray300 bg-bkg-3 px-4 py-3 shadow-lg">
        <PqOperationStatus
          expectedSeconds={360}
          show={loading && isRequestedSLHDSA && creationStep !== 'idle'}
          title={t('settings.slhDsaSetupInProgress')}
          warningSeconds={540}
        />
        {creationStep !== 'idle' && (
          <div className="mb-3 flex items-center justify-center gap-2">
            <LoadingSvg className="h-4 w-4 flex-shrink-0 animate-spin text-brand-royalblue" />
            <p className="text-xs text-brand-graylight">
              {creationStep === 'credential'
                ? t('connections.prepareSmartAccountStepCredential')
                : creationStep === 'deploying'
                ? t('connections.prepareSmartAccountStepDeploying')
                : creationStep === 'installing'
                ? t('connections.prepareSmartAccountStepInstalling')
                : t('connections.prepareSmartAccountStepSaving')}
            </p>
          </div>
        )}
        <div className="flex justify-center gap-3">
          <Button
            variant="secondary"
            type="button"
            onClick={() => window.close()}
            disabled={loading}
          >
            {t('buttons.cancel')}
          </Button>
          <Button
            variant="primary"
            type="button"
            onClick={approve}
            disabled={
              loading ||
              progressRef.current?.completed ||
              progressRef.current?.submitting ||
              hasExternalPasskey ||
              (hasExternalEcdsaOwners && !externalEcdsaAcknowledged)
            }
            loading={loading}
          >
            {t('buttons.confirm')}
          </Button>
        </div>
      </ToastActionFooter>
    </div>
  );
};
