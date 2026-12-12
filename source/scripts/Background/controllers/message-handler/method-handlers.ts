import { ethErrors } from 'helpers/errors';

import {
  assertDappCallsAtomicSupport,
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
  getSmartAccountModulesProjection,
  SmartAccountModulesProjectionError,
} from '../../../../shared/smartAccountModules.ts';
import { hasLiveEoaCallsSequence } from '../../handlers/approvalSubmission';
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
  generateWalletBundleId,
  releaseSendCallsBundleReservation,
  reserveSendCallsBundle,
  resolveCallsStatus,
} from './sendCallsBundles';
import { IEnhancedRequestContext, MethodHandlerType } from './types';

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

      if (!networks.ethereum[targetChainId]) {
        throw ethErrors.provider.custom({
          code: 4902,
          message:
            'Chain not found. Please add it first using wallet_addEthereumChain.',
        });
      }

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
        const connection = dapp.get(host);
        if (
          !account?.address ||
          !connection ||
          (sendCallsRequest.from &&
            sendCallsRequest.from.toLowerCase() !==
              account.address.toLowerCase()) ||
          (sendCallsRequest.chainId !== undefined &&
            sendCallsRequest.chainId !== null &&
            Number(sendCallsRequest.chainId) !== activeNetwork?.chainId)
        )
          throw cleanErrorStack(
            ethErrors.provider.unauthorized(
              'The requested account or network is no longer selected'
            )
          );

        const approvedContext = {
          account: {
            address: account.address,
            id: connection.accountId,
            type: connection.accountType,
          },
          chainId: activeNetwork.chainId,
          rpcUrl: activeNetwork.url,
          sessionGeneration: wallet.getWalletSessionGeneration(),
          slip44: vaultGlobal.activeSlip44,
        };
        const smartAccountAtomicSupported =
          account?.isSmartAccount &&
          account.smartAccount?.chainId === activeNetwork?.chainId;

        assertDappCallsAtomicSupport(
          sendCallsRequest,
          Boolean(smartAccountAtomicSupported)
        );

        // Reserve the bundle id atomically before opening the approval popup
        // so concurrent wallet_sendCalls requests reusing the same id are
        // rejected (5720) instead of racing the post-broadcast record.
        const bundleId: string =
          sendCallsRequest.id ?? generateWalletBundleId();
        const reservationId = generateWalletBundleId();
        const reserved = await reserveSendCallsBundle(
          host,
          bundleId,
          {
            atomic:
              Boolean(smartAccountAtomicSupported) ||
              sendCallsRequest.atomicRequired === true,
            chainId: activeNetwork?.chainId,
            smartAccount: Boolean(smartAccountAtomicSupported),
          },
          reservationId,
          account.address
        );
        if (!reserved) {
          throw cleanErrorStack(
            ethErrors.rpc.custom({
              code: 5720,
              message:
                'There is already a bundle submitted with this id (Duplicate ID).',
            })
          );
        }

        try {
          return await requestCoordinator.coordinatePopupRequest(
            context,
            () =>
              popupPromise({
                signal: context.originalRequest.signal,
                sender: context.originalRequest.sender,
                host,
                route: methodConfig.popupRoute,
                eventName: methodConfig.popupEventName,
                data: {
                  ...sendCallsRequest,
                  from: account.address,
                  approvedContext,
                  bundleId,
                  reservationId,
                },
              }),
            methodConfig.popupRoute! // Explicit route parameter
          );
        } catch (error) {
          // Release only approvals that never entered submission. Navigation
          // can reject the popup while its controller action keeps sending.
          await releaseSendCallsBundleReservation(
            host,
            bundleId,
            reservationId
          );
          throw error;
        }
      }

      // EIP-5792 wallet_showCallsStatus: validate the bundle id (5730 for
      // unknown ids), then show a read-only status popup. The method itself
      // returns nothing for known ids.
      if (methodName === 'showCallsStatus') {
        if (!params || params.length < 1 || typeof params[0] !== 'string') {
          throw cleanErrorStack(
            ethErrors.rpc.invalidParams(
              'showCallsStatus requires a call bundle ID'
            )
          );
        }
        if (!hasLiveEoaCallsSequence(host, params[0]))
          await wallet.recoverStoppedEoaCalls(host, params[0], () => {
            if (hasLiveEoaCallsSequence(host, params[0]))
              throw new Error('Calls sequence is still active');
          });
        const callsStatus = await resolveCallsStatus(
          (bundleChainId: number) =>
            wallet?.getEvmProviderForChain(bundleChainId) ?? null,
          host,
          params[0]
        );
        return requestCoordinator
          .coordinatePopupRequest(
            context,
            () =>
              popupPromise({
                signal: context.originalRequest.signal,
                sender: context.originalRequest.sender,
                host,
                route: methodConfig.popupRoute,
                eventName: methodConfig.popupEventName,
                data: { callsStatus },
              }),
            methodConfig.popupRoute! // Explicit route parameter
          )
          .then(() => null);
      }

      const popupData = this.getPopupData(methodName, params, host);
      return requestCoordinator.coordinatePopupRequest(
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

        case 'getSmartAccountModules': {
          // Read-only module inventory for the connected smart account.
          try {
            return getSmartAccountModulesProjection(
              account,
              activeNetwork.chainId
            );
          } catch (error) {
            if (error instanceof SmartAccountModulesProjectionError)
              throw cleanErrorStack(
                ethErrors.rpc.invalidRequest(error.message)
              );
            throw error;
          }
        }

        case 'getCallsStatus':
          if (!params || params.length < 1 || typeof params[0] !== 'string') {
            throw cleanErrorStack(
              ethErrors.rpc.invalidParams(
                'getCallsStatus requires a call bundle ID'
              )
            );
          }

          if (!hasLiveEoaCallsSequence(host, params[0]))
            await wallet.recoverStoppedEoaCalls(host, params[0], () => {
              if (hasLiveEoaCallsSequence(host, params[0]))
                throw new Error('Calls sequence is still active');
            });
          return resolveCallsStatus(
            (bundleChainId: number) =>
              wallet?.getEvmProviderForChain(bundleChainId) ?? null,
            host,
            params[0]
          );

        case 'getCapabilities': {
          return projectDappCapabilities(
            normalizeDappCapabilitiesRequest(params),
            {
              accountAddress: account?.address,
              chain: {
                chainId: activeNetwork.chainId,
                batchSupported: true,
                atomicSupported: Boolean(
                  account?.isSmartAccount &&
                    account.smartAccount?.chainId === activeNetwork.chainId
                ),
              },
            }
          );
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
      case 'prepareSmartAccount':
        return {
          host,
          request: params?.[0] || {},
        };
      case 'requestSmartAccountModuleInstall':
        return {
          action: 'install',
          host,
          module: params?.[0] || {},
        };
      case 'requestSmartAccountModuleUninstall':
        return {
          action: 'uninstall',
          host,
          module: params?.[0] || {},
        };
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

    // Handle requestAccounts - connection middleware ensures we're connected
    if (methodName === 'requestAccounts') {
      const account = dapp.getAccount(host);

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

    if (method === 'pali_signInWithPQ') {
      const { dapp, wallet } = getController();
      const grant = dapp.get(host);
      const selected = store.getState().vault.activeAccount;
      if (
        !grant ||
        grant.accountId !== selected.id ||
        grant.accountType !== selected.type
      )
        throw cleanErrorStack(
          ethErrors.provider.unauthorized(
            'The connected account is no longer selected'
          )
        );
      if (!Array.isArray(params) || params.length !== 1)
        throw cleanErrorStack(
          ethErrors.rpc.invalidParams('Supply one PQ sign-in challenge')
        );
      const assertGrant = dapp.captureApproval(host);
      const lifetime = createDappApprovalLifetime(() => {
        try {
          assertGrant();
          const current = store.getState().vault.activeAccount;
          return (
            dapp.get(host) === grant &&
            current.id === selected.id &&
            current.type === selected.type
          );
        } catch {
          return false;
        }
      }, originalRequest.signal);
      const unsubscribe = store.subscribe(lifetime.isCurrent);
      let approval:
        | Awaited<ReturnType<typeof wallet.preparePqSignInApproval>>
        | undefined;
      try {
        const assertCurrent = () => {
          if (!lifetime.isCurrent()) throw requestCancelledError();
        };
        assertCurrent();
        approval = await wallet.preparePqSignInApproval(params[0], host, {
          assertCurrent,
          signal: lifetime.signal,
        });
        assertCurrent();
        const approved = await requestCoordinator.coordinatePopupRequest(
          context,
          () =>
            popupPromise({
              signal: lifetime.signal,
              sender: originalRequest.sender,
              host,
              route: methodConfig.popupRoute!,
              eventName: methodConfig.popupEventName!,
              data: { pqSignInApprovalId: approval!.id },
            }),
          methodConfig.popupRoute!
        );
        assertCurrent();
        if (
          !approved ||
          typeof approved !== 'object' ||
          !('approved' in approved) ||
          approved.approved !== true
        )
          throw cleanErrorStack(ethErrors.provider.userRejectedRequest());
        return approval.take();
      } finally {
        unsubscribe();
        approval?.cancel();
        lifetime.dispose();
      }
    }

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
              if (readIdentity() !== identity) throw requestCancelledError();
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
