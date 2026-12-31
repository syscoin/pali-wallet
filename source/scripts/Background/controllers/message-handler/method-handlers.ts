import { ethErrors } from 'helpers/errors';

import {
  assertDappCallsAtomicSupport,
  isDappCallsId,
  normalizeDappCallsRequest,
} from '../../../../shared/dappCalls.ts';
import {
  normalizeDappCapabilitiesRequest,
  projectDappCapabilities,
} from '../../../../shared/dappCapabilities.ts';
import { projectDappPermissions } from '../../../../shared/dappPermissions.ts';
import {
  isDappWalletRead,
  normalizeDappWalletRead,
  projectWalletAccount,
  projectWalletBalance,
  projectWalletTokens,
} from '../../../../shared/dappWalletReads';
import {
  frameSiteNetwork,
  frameSiteOrigin,
} from '../../../../shared/frameSite';
import { isFrameWeb3Message } from '../../../../shared/frameWeb3';
import { assertSupportedSyscoinNetwork } from '../../../../shared/syscoinNetworkPolicy';
import { isLegacyEvmWalletKey } from '../../../../wallet/legacyEvmWalletKey';
import { hasLiveEoaCallsSequence } from '../../handlers/approvalSubmission';
import {
  canSendFrameBatch,
  captureFrameApproval,
  readFrameBatchStatus,
} from '../../handlers/nevmFrameApproval';
import { getController } from 'scripts/Background';
import { EthProvider } from 'scripts/Provider/EthProvider';
import { SysProvider } from 'scripts/Provider/SysProvider';
import store from 'state/store';
import { INetworkType } from 'types/network';
import cleanErrorStack from 'utils/cleanErrorStack';
import { createDappApprovalLifetime } from 'utils/dappApprovalLifetime';
import { isHexString } from 'utils/ethersV6Compat';
import { networkChain } from 'utils/network';
import { createSentryDappApprovalLifetime } from 'utils/sentry/approvalLifetime';
import { IUtxoSigningContext } from 'utils/utxoSigningContext';

import { getUnrestrictedMethods } from './method-registry';
import { popupPromise } from './popup-promise';
import { executeMethodWithCache } from './provider-cache';
import { requestCancelledError } from './request-lifetime';
import { requestCoordinator } from './request-pipeline';
import {
  getStoredSendCallsBundle,
  resolveCallsStatus,
} from './sendCallsBundles';
import {
  IEnhancedRequestContext,
  MethodHandlerType,
  MethodRoute,
} from './types';

export {
  clearProviderCache,
  MAX_PROVIDER_CACHE_ENTRIES,
} from './provider-cache';

// Base interface for method handlers
export interface IMethodHandler {
  canHandle(context: IEnhancedRequestContext): boolean;
  handle(context: IEnhancedRequestContext): Promise<any>;
}

// Check if method requires active account
function validateActiveAccount(context: IEnhancedRequestContext, account: any) {
  if (context.methodConfig.requiresActiveAccount && !account) {
    throw cleanErrorStack(ethErrors.provider.unauthorized('Not connected'));
  }
}

function reviewFrame(context: IEnhancedRequestContext) {
  const { originalRequest } = context;
  const { host, method } = originalRequest;
  return requestCoordinator.coordinatePopupRequest(
    context,
    async () => {
      const frame = captureFrameApproval(originalRequest);
      try {
        return await popupPromise({
          host,
          sender: originalRequest.sender,
          signal: frame.signal,
          route: MethodRoute.NevmFrame,
          eventName: method,
          frame,
        });
      } finally {
        frame.dispose();
      }
    },
    MethodRoute.NevmFrame
  );
}

function frameGrant(host: string) {
  const network = store.getState()?.vault?.activeNetwork;
  return (
    !!frameSiteNetwork(network) &&
    getController().dapp.get(host)?.accountType === 'HDAccount'
  );
}

// Only the projected Frame address may authorize a batch or read its history.
// The underlying HD account has a different address on legacy networks.
function frameBatchScope(host: string) {
  const { vault, vaultGlobal } = store.getState();
  const network = vault?.activeNetwork;
  if (
    !frameSiteOrigin(network, host) ||
    vault.isBitcoinBased ||
    vaultGlobal?.activeSlip44 !== 60 ||
    vault.activeAccount?.type !== 'HDAccount'
  )
    return;
  const { dapp, wallet } = getController();
  const grant = dapp.get(host);
  const sender = dapp.getAccount(host)?.address;
  const selected = vault.accounts.HDAccount?.[vault.activeAccount.id];
  if (
    !sender ||
    grant?.accountType !== 'HDAccount' ||
    grant.chain !== 'ethereum' ||
    grant.accountId !== vault.activeAccount.id ||
    !isLegacyEvmWalletKey('HDAccount', selected) ||
    selected.id !== grant.accountId ||
    sender.toLowerCase() === selected.address.toLowerCase() ||
    !wallet.isUnlocked()
  )
    return;
  return {
    network,
    grant,
    sender,
    session: wallet.getWalletSessionGeneration(),
    wallet,
  };
}

function assertBatchScope(
  host: string,
  scope: NonNullable<ReturnType<typeof frameBatchScope>>
) {
  const current = frameBatchScope(host);
  if (
    !current ||
    current.grant !== scope.grant ||
    current.network !== scope.network ||
    current.sender !== scope.sender ||
    current.wallet !== scope.wallet ||
    current.session !== scope.session
  )
    throw cleanErrorStack(
      ethErrors.provider.unauthorized('Frame connection changed.')
    );
}

async function eligibleBatch(host: string) {
  const scope = frameBatchScope(host);
  if (!scope) return false;
  const enabled = await canSendFrameBatch(scope.network, scope.sender);
  assertBatchScope(host, scope);
  return enabled;
}

async function getCallsStatus(host: string, params: readonly unknown[]) {
  if (
    !Array.isArray(params) ||
    params.length !== 1 ||
    !isDappCallsId(params[0])
  )
    throw cleanErrorStack(
      ethErrors.rpc.invalidParams('Expected one hexadecimal call bundle ID.')
    );
  const id = params[0];
  const { wallet } = getController();
  const scope = frameBatchScope(host);
  if (scope) {
    const status = await readFrameBatchStatus({
      network: scope.network,
      origin: host,
      sender: scope.sender,
      id,
    });
    assertBatchScope(host, scope);
    if (status !== undefined) return { result: status, scope };
  }
  // Recovery may touch transaction state. Only run it for an existing legacy
  // record owned by the requesting origin, never for an unknown Frame ID.
  const legacy = await getStoredSendCallsBundle(host, id);
  if (!legacy)
    throw cleanErrorStack(
      ethErrors.rpc.custom({
        code: 5730,
        message: 'Unknown bundle id',
      })
    );
  if (scope) assertBatchScope(host, scope);
  if (!hasLiveEoaCallsSequence(host, id))
    await wallet.recoverStoppedEoaCalls(host, id, () => {
      if (hasLiveEoaCallsSequence(host, id))
        throw new Error('Calls sequence is still active');
    });
  const result = await resolveCallsStatus(
    (bundleChainId: number) =>
      wallet?.getEvmProviderForChain(bundleChainId) ?? null,
    host,
    id
  );
  return { result, scope: undefined };
}

async function connectFrame(context: IEnhancedRequestContext) {
  const host = context.originalRequest.host;
  const { dapp } = getController();
  const address = await reviewFrame(context);
  const current = dapp.getAccount(host);
  if (!frameGrant(host) || !current || current.address !== address)
    throw cleanErrorStack(
      ethErrors.provider.unauthorized('Frame connection changed.')
    );
  return current.address;
}

// Wallet method handlers
export class WalletMethodHandler implements IMethodHandler {
  canHandle(context: IEnhancedRequestContext): boolean {
    return context.methodConfig.handlerType === MethodHandlerType.Wallet;
  }

  async handle(context: IEnhancedRequestContext): Promise<any> {
    const { originalRequest, methodConfig } = context;
    const { host, method, params } = originalRequest;
    const methodName = method.split('_')[1] || method;
    if (isDappWalletRead(method)) normalizeDappWalletRead(method, params);

    const { dapp, wallet } = getController();
    const state = store.getState();

    // Special handling for provider initialization methods
    const isProviderInitMethod = [
      'getProviderState',
      'getSysProviderState',
    ].includes(methodName);

    // Safety check for vault state initialization
    if (!state.vault || !state.vaultGlobal) {
      if (!isProviderInitMethod) {
        throw cleanErrorStack(
          new Error(
            'Vault state not initialized. Please try again in a moment.'
          )
        );
      }
      // For provider init methods, we'll handle this gracefully in the switch cases
    }

    const { vault, vaultGlobal } = state;
    // Don't destructure these variables if vault is not initialized
    let activeNetwork, isBitcoinBased, accountAssets, networks;

    if (vault) {
      ({ activeNetwork, isBitcoinBased, accountAssets } = vault);
    }

    if (vaultGlobal) {
      ({ networks } = vaultGlobal);
    }

    const account = dapp.getAccount(host);

    // Validate active account if required
    validateActiveAccount(context, account);

    // Handle network switching methods
    if (methodName === 'switchEthereumChain') {
      if (!params?.[0]?.chainId) {
        throw cleanErrorStack(
          ethErrors.rpc.invalidParams('chainId is required')
        );
      }

      const targetChainId = Number(params[0].chainId);

      if (!isBitcoinBased && activeNetwork.chainId === targetChainId) {
        return null; // Already on the correct chain
      }

      const target = networks.ethereum[targetChainId];
      if (!target) {
        throw ethErrors.provider.custom({
          code: 4902,
          message:
            'Chain not found. Please add it first using wallet_addEthereumChain.',
        });
      }
      assertSupportedSyscoinNetwork(target);

      return requestCoordinator.coordinatePopupRequest(
        context,
        () =>
          popupPromise({
            signal: context.originalRequest.signal,
            sender: context.originalRequest.sender,
            host,
            route: methodConfig.popupRoute!,
            eventName: methodConfig.popupEventName!,
            data: { chainId: targetChainId },
          }),
        methodConfig.popupRoute! // Explicit route parameter
      );
    }
    // Handle popup-based methods using registry configuration
    if (
      methodConfig.hasPopup &&
      methodConfig.popupRoute &&
      methodConfig.popupEventName
    ) {
      if (methodName === 'sendCalls') {
        if (!params || params.length !== 1)
          throw ethErrors.rpc.invalidParams('Expected one calls request');
        const sendCallsRequest = normalizeDappCallsRequest(params[0]);
        if (!(await eligibleBatch(host))) {
          assertDappCallsAtomicSupport(sendCallsRequest, false);
          throw cleanErrorStack(
            ethErrors.provider.unsupportedMethod(
              'Connect a supported Frame account to send calls.'
            )
          );
        }
        const id = await reviewFrame(context);
        return sendCallsRequest.version === '2.0.0' ? { id } : id;
      }

      // EIP-5792 wallet_showCallsStatus: validate the bundle id (5730 for
      // unknown ids), then show a read-only status popup. The method itself
      // returns nothing for known ids.
      if (methodName === 'showCallsStatus') {
        const { result, scope } = await getCallsStatus(host, params);
        // This popup serializes its data in the URL and displays no event logs.
        const callsStatus = {
          ...result,
          receipts: result.receipts?.map((receipt) => ({
            ...receipt,
            logs: [],
          })),
        };
        return requestCoordinator
          .coordinatePopupRequest(
            context,
            () => {
              if (scope) assertBatchScope(host, scope);
              return popupPromise({
                signal: context.originalRequest.signal,
                sender: context.originalRequest.sender,
                host,
                route: methodConfig.popupRoute,
                eventName: methodConfig.popupEventName,
                data: { callsStatus, ...(scope && { frameBatch: true }) },
              });
            },
            methodConfig.popupRoute! // Explicit route parameter
          )
          .then(() => null);
      }

      const popupData = this.getPopupData(methodName, params, host);
      const result = await requestCoordinator.coordinatePopupRequest(
        context,
        () =>
          popupPromise({
            signal: context.originalRequest.signal,
            sender: context.originalRequest.sender,
            host,
            route: methodConfig.popupRoute,
            eventName: methodConfig.popupEventName,
            data: popupData,
          }),
        methodConfig.popupRoute! // Explicit route parameter
      );
      if (method === 'wallet_requestPermissions' && frameGrant(host)) {
        const address = await connectFrame(context);
        return projectDappPermissions(host, address, dapp.get(host).date, [
          dapp.getNetwork().chainId,
        ]);
      }
      return result;
    }

    // Handle non-popup methods
    return executeMethodWithCache(context, async () => {
      // Shared temp holder for provider accounts across provider-state cases
      let providerAccounts: string[] = [];
      switch (methodName) {
        case 'isLocked':
          return !wallet.isUnlocked();

        case 'isConnected':
          return dapp.isConnected(host);

        case 'getChangeAddress':
          return wallet.getChangeAddress(account.id);

        case 'getAccount':
          return wallet.isUnlocked()
            ? projectWalletAccount(account, activeNetwork)
            : null;

        case 'getBalance':
          return projectWalletBalance(
            wallet.isUnlocked() && !account.xpub?.startsWith('p2mrw1:')
              ? account.balances[networkChain()]
              : null
          );

        case 'getNetwork':
          return dapp.getNetwork();

        case 'getPublicKey':
          return wallet.isUnlocked() && !account.xpub?.startsWith('p2mrw1:')
            ? account.xpub
            : null;

        case 'getAddress':
          return wallet.isUnlocked() ? account.address : null;

        case 'getTokens': {
          if (frameGrant(host)) return { ethereum: [], syscoin: [] };
          if (account?.xpub?.startsWith('p2mrw1:'))
            return { ethereum: [], syscoin: [] };
          const connectedDapp = dapp.get(host);
          if (
            !wallet.isUnlocked() ||
            !account ||
            !connectedDapp ||
            !accountAssets
          ) {
            return [];
          }
          return projectWalletTokens(
            accountAssets[connectedDapp.accountType]?.[
              connectedDapp.accountId
            ] || [],
            { kind: 'all' }
          );
        }

        case 'estimateFee':
          return wallet.getRecommendedFee();

        case 'getPermissions':
          // Check if dapp is actually connected
          const dappInfo = dapp.get(host);
          if (!dappInfo || !account) {
            // No permissions if not connected
            return [];
          }

          // Get the current network info
          const network = dapp.getNetwork();

          return projectDappPermissions(
            host,
            account.address,
            dappInfo.date,
            vault && !vault.isBitcoinBased ? [network.chainId] : undefined
          );

        case 'revokePermissions':
          // Check params to see which permissions to revoke
          // params[0] should be an object with permission names as keys
          // e.g., { eth_accounts: {} } to revoke account access
          const permissionsToRevoke = params?.[0] || {};

          // For now, any revocation request will disconnect the dapp entirely
          // This matches the current behavior but avoids reconnection loops
          if (Object.keys(permissionsToRevoke).length > 0) {
            // Revoking an already absent permission is a successful no-op.
            // Actual persistence failures must still reject the request.
            await dapp.revoke(host, { allowAlreadyDisconnected: true });
          }

          // Return null per EIP-2255 spec
          return null;

        case 'getProviderState':
          // Special handling for provider initialization
          if (!vault || isBitcoinBased === undefined || !activeNetwork) {
            // Return safe defaults during initialization
            return {
              accounts: [],
              chainId: '0x39', // Default to Syscoin mainnet
              isUnlocked: false,
              networkVersion: 57,
              isBitcoinBased: false, // Default for Ethereum provider
            };
          }

          // Return accounts if wallet is unlocked, similar to eth_accounts
          providerAccounts = [];
          if (wallet.isUnlocked() && !isBitcoinBased) {
            if (account) {
              providerAccounts = [account.address];
            }
          }

          return {
            accounts: providerAccounts,
            chainId: `0x${activeNetwork.chainId.toString(16)}`,
            isUnlocked: wallet.isUnlocked(),
            networkVersion: activeNetwork.chainId,
            isBitcoinBased,
          };

        case 'getSysProviderState':
          // Special handling for provider initialization
          // This method is called very early when the page loads
          if (!vault || isBitcoinBased === undefined || !activeNetwork) {
            // Return safe defaults during initialization
            return {
              accounts: [],
              xpub: null,
              blockExplorerURL: null,
              isUnlocked: false,
              isBitcoinBased: true, // Default to true for Syscoin provider
            };
          }
          // Return accounts if wallet is unlocked, similar to eth_accounts
          providerAccounts = [];
          if (wallet.isUnlocked() && isBitcoinBased) {
            if (account) {
              providerAccounts = [account.address];
            }
          }
          return {
            accounts: providerAccounts,
            xpub:
              wallet.isUnlocked() && isBitcoinBased
                ? account?.xpub || null
                : null,
            blockExplorerURL: null,
            isUnlocked: wallet.isUnlocked(),
            isBitcoinBased,
          };

        case 'getSysAssetMetadata':
          if (
            !params ||
            typeof params[0] !== 'string' ||
            !/^\d{1,20}$/.test(params[0])
          ) {
            throw cleanErrorStack(
              ethErrors.rpc.invalidParams(
                'getSysAssetMetadata requires a numeric asset GUID'
              )
            );
          }
          if (!isBitcoinBased) return null;
          // The page must not turn this public metadata method into a
          // privileged cross-origin fetch proxy. The provider may echo the
          // selected backend, but cannot choose a different request URL.
          if (
            params[1] !== undefined &&
            (typeof params[1] !== 'string' ||
              params[1].replace(/\/$/, '') !==
                activeNetwork.url.replace(/\/$/, ''))
          ) {
            throw cleanErrorStack(
              ethErrors.rpc.invalidParams(
                'Asset metadata is only available from the selected network'
              )
            );
          }
          return wallet.getSysAssetMetadata(params[0], activeNetwork.url);

        case 'getCallsStatus':
          return (await getCallsStatus(host, params)).result;
        case 'getCapabilities': {
          const requested = normalizeDappCapabilitiesRequest(params);
          const queried =
            !requested.chains ||
            requested.chains.includes(
              '0x' + activeNetwork.chainId.toString(16)
            );
          const enabled =
            queried &&
            !!account &&
            (!requested.address ||
              requested.address === account.address.toLowerCase()) &&
            (await eligibleBatch(host));
          return projectDappCapabilities(requested, {
            accountAddress: account?.address,
            chain: {
              chainId: activeNetwork.chainId,
              frameSupported: !!account && frameGrant(host),
              batchSupported: enabled,
              atomicSupported: enabled,
            },
          });
        }

        default:
          throw cleanErrorStack(ethErrors.rpc.methodNotFound());
      }
    });
  }

  private getPopupData(methodName: string, params: any[], host: string): any {
    // Get current context
    const { dapp } = getController();
    const { vault } = store.getState();
    const { activeAccount, accounts, isBitcoinBased } = vault;

    switch (methodName) {
      case 'changeAccount':
      case 'requestPermissions':
        // For these methods, we need to pass the current account info
        // First try to get the dapp's connected account, fallback to active account
        const dappInfo = dapp.get(host);
        let currentAccountId = dappInfo?.accountId;
        let currentAccountType = dappInfo?.accountType;

        // Validate that the dapp's connected account is valid for current network type
        if (
          currentAccountId !== undefined &&
          currentAccountType !== undefined
        ) {
          const connectedAccount =
            accounts[currentAccountType]?.[currentAccountId];
          if (connectedAccount) {
            const isAccountValid = isBitcoinBased
              ? !isHexString(connectedAccount.address)
              : isHexString(connectedAccount.address);

            if (!isAccountValid) {
              // Dapp's account is invalid for current network type
              // Don't pass it to the popup
              currentAccountId = undefined;
              currentAccountType = undefined;
            }
          }
        }

        return {
          currentAccountId: currentAccountId ?? activeAccount?.id,
          currentAccountType: currentAccountType ?? activeAccount?.type,
          network: params?.[0],
          params,
        };
      case 'watchAsset':
        return { asset: params?.[0] || null };
      case 'addEthereumChain':
        return { chainConfig: params?.[0] };
      default:
        return {};
    }
  }
}

// Special handler for internal methods
export class InternalMethodHandler implements IMethodHandler {
  canHandle(context: IEnhancedRequestContext): boolean {
    return context.methodConfig.handlerType === MethodHandlerType.Internal;
  }

  async handle(): Promise<any> {
    // Internal methods (ENABLE, DISABLE, etc.) are handled in the message handler
    // This handler exists for completeness but shouldn't be called
    throw cleanErrorStack(ethErrors.rpc.methodNotFound());
  }
}

// Ethereum method handlers
export class EthMethodHandler implements IMethodHandler {
  canHandle(context: IEnhancedRequestContext): boolean {
    return context.methodConfig.handlerType === MethodHandlerType.Eth;
  }

  async handle(context: IEnhancedRequestContext): Promise<any> {
    const { originalRequest, methodConfig } = context;
    const { host, method, params } = originalRequest;
    const methodName = method.split('_')[1] || method;

    const { dapp, wallet } = getController();
    const { vault } = store.getState();
    const { activeNetwork, isBitcoinBased } = vault;

    // Handle special cached methods
    if (methodConfig.cacheKey) {
      return executeMethodWithCache(context, async () => {
        switch (methodName) {
          case 'chainId':
            return `0x${activeNetwork.chainId.toString(16)}`;
          case 'accounts':
            // For eth_accounts, return accounts only if:
            // 1. Wallet is unlocked
            // 2. On EVM network
            // 3. Dapp is connected
            // This matches MetaMask behavior - when locked, return empty array
            if (!wallet.isUnlocked() || isBitcoinBased) {
              return [];
            }

            // Check if dapp is connected
            const connectedAccount = dapp.getAccount(host);
            if (connectedAccount) {
              return [connectedAccount.address.toLowerCase()];
            }

            // Not connected - return empty array
            return [];
          case 'version': // net_version
            return activeNetwork.chainId.toString();
          default:
            // Fall through to provider methods
            break;
        }
      });
    }

    if (
      (method === 'eth_sendTransaction' || isFrameWeb3Message(method)) &&
      frameGrant(host)
    )
      return reviewFrame(context);
    // Handle requestAccounts - connection middleware ensures we're connected
    if (methodName === 'requestAccounts') {
      const account = dapp.getAccount(host);
      if (!account && method === 'eth_requestAccounts' && frameGrant(host))
        return [(await connectFrame(context)).toLowerCase()];

      if (!account) {
        throw cleanErrorStack(ethErrors.provider.unauthorized('Not connected'));
      }
      return [account.address.toLowerCase()];
    }

    // Handle changeUTXOEVM - already processed by middleware
    if (methodName === 'changeUTXOEVM') {
      // The utxoEvmSwitchMiddleware has already handled the network switch
      // Just return null to indicate success
      return null;
    }

    // Handle popup-based methods using registry configuration
    if (
      methodConfig.hasPopup &&
      methodConfig.popupRoute &&
      methodConfig.popupEventName &&
      methodName !== 'sendTransaction'
    ) {
      // For eth methods, params might be objects or arrays

      return requestCoordinator.coordinatePopupRequest(
        context,
        () =>
          popupPromise({
            signal: context.originalRequest.signal,
            sender: context.originalRequest.sender,
            host,
            route: methodConfig.popupRoute,
            eventName: methodConfig.popupEventName,
            data: params,
          }),
        methodConfig.popupRoute! // Explicit route parameter
      );
    }

    // Get the provider for non-popup methods
    const provider = EthProvider(host, context);

    // Select by registry, not result: false is a valid Ethereum RPC response.
    const result = getUnrestrictedMethods().includes(method)
      ? await provider.unrestrictedRPCMethods(method, params)
      : await provider.restrictedRPCMethods(method, params);
    if (result === undefined) {
      throw cleanErrorStack(ethErrors.rpc.methodNotFound());
    }

    return result;
  }
}

// Syscoin method handlers
export class SysMethodHandler implements IMethodHandler {
  canHandle(context: IEnhancedRequestContext): boolean {
    return context.methodConfig.handlerType === MethodHandlerType.Sys;
  }

  async handle(context: IEnhancedRequestContext): Promise<any> {
    const { originalRequest, methodConfig } = context;
    const { host, method, params } = originalRequest;
    const methodName = method.split('_')[1] || method;

    // Handle requestAccounts - get UTXO address from vault state
    if (methodName === 'requestAccounts') {
      const { dapp } = getController();
      const account = dapp.getAccount(host);

      if (!account) {
        throw cleanErrorStack(ethErrors.provider.unauthorized('Not connected'));
      }
      // For sys_requestAccounts, return address (consistent with eth_requestAccounts)
      // Note: Bridge can get full account details via wallet_getAccount if needed
      return [account.address];
    }

    // Handle changeUTXOEVM - already processed by middleware
    if (methodName === 'changeUTXOEVM') {
      // The utxoEvmSwitchMiddleware has already handled the network switch
      // Just return null to indicate success
      return null;
    }

    // Handle sys_switchChain (UTXO -> UTXO) - processed by middleware opening popup
    if (methodName === 'switchChain') {
      return null;
    }

    // Handle popup-based methods using registry configuration
    if (
      methodConfig.hasPopup &&
      methodConfig.popupRoute &&
      methodConfig.popupEventName
    ) {
      // For sys methods, params are usually in array form already
      let popupData = params?.[0] || params;
      let sentryResponseRetained = false;
      let sentryApprovalId: string | undefined;
      let utxoLifetime:
        | ReturnType<typeof createDappApprovalLifetime>
        | undefined;
      let unsubscribeUtxo: (() => void) | undefined;
      let sentryLifetime:
        | ReturnType<typeof createSentryDappApprovalLifetime>
        | undefined;
      try {
        if (
          methodName === 'signSentryOperation' ||
          methodName === 'linkSentryNode' ||
          methodName === 'signSentryVote'
        ) {
          const { dapp, wallet } = getController();
          const connection = dapp.get(host);
          const { vault } = store.getState();
          if (
            !connection ||
            !vault.isBitcoinBased ||
            vault.activeNetwork.kind !== INetworkType.Syscoin ||
            connection.accountId !== vault.activeAccount.id ||
            connection.accountType !== vault.activeAccount.type
          )
            throw cleanErrorStack(
              ethErrors.provider.unauthorized(
                'The connected account is no longer selected'
              )
            );
          if (!Array.isArray(params) || params.length !== 1)
            throw cleanErrorStack(
              ethErrors.rpc.invalidParams('Supply one typed Sentry operation')
            );
          const assertGrant = dapp.captureApproval(host);
          // Preparing the first request initializes wallet.sentryController.
          // Track the wallet by reference so that lazy state cannot retire it.
          const readIdentity = () => {
            const current = store.getState();
            return JSON.stringify({
              root: current.vault.accounts?.HDAccount?.[0]?.xpub,
              session: wallet.getWalletSessionGeneration(),
              account: current.vault.activeAccount,
              network: current.vault.activeNetwork,
              slip44: current.vaultGlobal.activeSlip44,
            });
          };
          const identity = readIdentity();
          sentryLifetime = createSentryDappApprovalLifetime(
            method,
            () => {
              assertGrant();
              if (
                getController().wallet !== wallet ||
                readIdentity() !== identity
              )
                throw requestCancelledError();
            },
            context.originalRequest.signal
          );
          sentryApprovalId =
            methodName === 'linkSentryNode'
              ? await wallet.prepareSentryLink(params[0], host)
              : methodName === 'signSentryVote'
              ? await wallet.prepareSentryVote(params[0], host, sentryLifetime)
              : await wallet.prepareSentryOperation(
                  params[0],
                  host,
                  sentryLifetime
                );
          sentryLifetime.assertCurrent();
          // The site never controls the popup's request, origin, key list or review.
          popupData = { sentryApprovalId };
        }

        if (methodName === 'sign' || methodName === 'signAndSend') {
          const { dapp, wallet } = getController();
          const connection = dapp.get(host);
          const account = dapp.getAccount(host);
          const { vault, vaultGlobal } = store.getState();
          if (
            !connection ||
            !account ||
            !vault.isBitcoinBased ||
            vault.activeNetwork.kind !== INetworkType.Syscoin ||
            vault.activeAccount.id !== connection.accountId ||
            vault.activeAccount.type !== connection.accountType
          ) {
            throw cleanErrorStack(
              ethErrors.provider.unauthorized(
                'The connected account is no longer selected'
              )
            );
          }
          const approvedContext: IUtxoSigningContext = {
            account: {
              id: connection.accountId,
              type: connection.accountType,
              address: account.address,
              xpub: account.xpub,
            },
            chainId: vault.activeNetwork.chainId,
            kind: vault.activeNetwork.kind,
            rpcUrl: vault.activeNetwork.url,
            slip44: vaultGlobal.activeSlip44,
          };
          const lifetime = createDappApprovalLifetime(
            () => dapp.get(host) === connection,
            context.originalRequest.signal
          );
          utxoLifetime = lifetime;
          // Retire on removal even if a failed durable revoke restores the grant.
          unsubscribeUtxo = store.subscribe(lifetime.isCurrent);
          if (!lifetime.isCurrent()) throw requestCancelledError();
          // Never accept a site's same-named authorization object.
          const sentryFeeAuthorization = await wallet.prepareSentryFeePsbt(
            popupData,
            host,
            methodName === 'sign'
          );
          if (!lifetime.isCurrent()) throw requestCancelledError();
          popupData = { ...popupData, approvedContext, sentryFeeAuthorization };
        }
        const result = await requestCoordinator.coordinatePopupRequest(
          context,
          () =>
            popupPromise({
              signal:
                sentryLifetime?.signal ??
                utxoLifetime?.signal ??
                context.originalRequest.signal,
              sender: context.originalRequest.sender,
              host,
              route: methodConfig.popupRoute!,
              eventName: methodConfig.popupEventName!,
              data: popupData,
            }),
          methodConfig.popupRoute!
        );
        if (sentryLifetime) {
          const publication =
            methodName === 'signSentryOperation'
              ? await getController().wallet.captureSentryFeeDisclosure(
                  sentryApprovalId!
                )
              : {
                  disclose: sentryLifetime.assertCurrent,
                  retire: () => undefined,
                };
          sentryLifetime.retainResponse(result, publication);
          sentryResponseRetained = methodName === 'signSentryOperation';
        }
        return result;
      } finally {
        unsubscribeUtxo?.();
        utxoLifetime?.dispose();
        if (sentryApprovalId && !sentryResponseRetained) {
          const wallet = getController().wallet;
          await (methodName === 'linkSentryNode'
            ? wallet.cancelSentryLink(sentryApprovalId)
            : methodName === 'signSentryVote'
            ? wallet.cancelSentryVoteApproval(sentryApprovalId)
            : wallet.cancelSentryApproval(sentryApprovalId)
          ).catch(() => undefined);
        }
        sentryLifetime?.release();
      }
    }

    // Get the provider for non-popup methods
    const provider = SysProvider(host);

    // Use the provider methods directly
    const providerMethod = provider[methodName];
    if (!providerMethod || typeof providerMethod !== 'function') {
      throw cleanErrorStack(ethErrors.rpc.methodNotFound());
    }

    // Execute the method - always pass array for consistency
    return await providerMethod(params || []);
  }
}

// Create a composite handler
export class CompositeMethodHandler implements IMethodHandler {
  private handlers: IMethodHandler[] = [];

  addHandler(handler: IMethodHandler): CompositeMethodHandler {
    this.handlers.push(handler);
    return this;
  }

  canHandle(context: IEnhancedRequestContext): boolean {
    return this.handlers.some((h) => h.canHandle(context));
  }

  async handle(context: IEnhancedRequestContext): Promise<any> {
    const handler = this.handlers.find((h) => h.canHandle(context));
    if (!handler) {
      throw cleanErrorStack(ethErrors.rpc.methodNotFound());
    }
    return handler.handle(context);
  }
}

// Create the default method handler
export function createDefaultMethodHandler(): CompositeMethodHandler {
  return new CompositeMethodHandler()
    .addHandler(new InternalMethodHandler())
    .addHandler(new WalletMethodHandler())
    .addHandler(new EthMethodHandler())
    .addHandler(new SysMethodHandler());
}
