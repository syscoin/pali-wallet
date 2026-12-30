import { ethErrors } from 'helpers/errors';

import {
  normalizeDappModeRequest,
  requiresDappModeSwitch,
} from '../../../../shared/dappChainScope.ts';
import {
  isDappEncryptionMethod,
  readDappEncryptionRequest,
  supportsDappEncryptionAccount,
} from '../../../../shared/dappEncryptionRequest';
import { projectDappPermissions } from '../../../../shared/dappPermissions.ts';
import { projectWalletAccount } from '../../../../shared/dappWalletReads';
import { normalizeFrameBatch } from '../../../../shared/frameBatch';
import {
  frameSiteCall,
  frameSiteNetwork,
  frameSiteOrigin,
} from '../../../../shared/frameSite';
import {
  isFrameWeb3Message,
  readFrameWeb3Message,
} from '../../../../shared/frameWeb3';
import {
  assertSupportedSyscoinNetwork,
  assertZksysDappPolicy,
  canReviewEvmDappRequest,
  isLegacyEvmDappSigningMethod,
  legacyEvmSigningDisabledReason,
} from '../../../../shared/syscoinNetworkPolicy';
import { DAPP_REQUEST_LIMITS } from '../../../../utils/requestPayloadBudget';
import { isEvmDappSigningKey } from '../../../../wallet/legacyEvmWalletKey';
import {
  getMessageSignGrantReplacement,
  watchConnectedMessageSignGrant,
} from '../../handlers/messageSignApproval';
import { waitForExternalWalletClosure } from '../externalWalletCreation';
import { getController } from 'scripts/Background';
import store from 'state/store';
import type { IDAppAccountSelectionContext } from 'types/controllers';
import { INetworkType, KeyringAccountType } from 'types/network';
import cleanErrorStack from 'utils/cleanErrorStack';
import { assertDappRequestWorkBudget } from 'utils/dappRequestWorkBudget';
import { getBlacklistTargetsForEvmCallWithContractType } from 'utils/evmCallBlacklist';
import { normalizeNftTokenId } from 'utils/nftTokenId';
import { getPersonalSignParams } from 'utils/personalSignReview';
import { blacklistService } from 'utils/security/blacklistService';

import { clearProviderCache } from './method-handlers';
import {
  isMethodAllowedForHardwareWallet,
  methodRequiresConnection,
} from './method-registry';
import { spamFilterMiddleware } from './middleware/spamFilterMiddleware';
import { typedDataValidationMiddleware } from './middleware/typedDataValidationMiddleware';
import { popupPromise } from './popup-promise';
import { assertRequestActive, requestCancelledError } from './request-lifetime';
import {
  IEnhancedRequestContext,
  NetworkPreference,
  NetworkEnforcement,
  MethodRoute,
} from './types';
import type { IEvmCallBlacklistTarget } from '../../../../shared/evmCallBlacklist.ts';

// Type for the request executor function
export type RequestExecutor = (
  host: string,
  data: {
    method: string;
    network?: string;
    params?: any;
  },
  requestContext?: Pick<
    IEnhancedRequestContext['originalRequest'],
    'sender' | 'signal'
  >
) => Promise<any>;

// A failed observation must not prevent the user from approving another
// network. Only existing network-control methods can recover from error;
// connecting/switching and all ordinary requests still require idle.
const NETWORK_RECOVERY_METHODS = new Set([
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
  'sys_switchChain',
  'eth_changeUTXOEVM',
  'sys_changeUTXOEVM',
]);
// Bind sends and messages before either queue. A network switch cannot
// turn a Frame request into an ordinary Ethereum signature, or vice versa.
const siteRoutes = new WeakMap<IEnhancedRequestContext, string>();
function checkZksysPolicy(context: IEnhancedRequestContext) {
  const { method, host } = context.originalRequest;
  const network = store.getState()?.vault?.activeNetwork;
  if (
    method === 'eth_sendTransaction' ||
    method === 'wallet_sendCalls' ||
    isFrameWeb3Message(method)
  ) {
    const target = frameSiteNetwork(network);
    const route = target ? target.chainId + '/' + target.genesis : 'legacy';
    if (siteRoutes.has(context) && siteRoutes.get(context) !== route)
      throw cleanErrorStack(
        ethErrors.provider.unauthorized('The connected network changed.')
      );
    siteRoutes.set(context, route);
    if (target && frameSiteOrigin(network, host)) return;
  }
  assertZksysDappPolicy(method, network);
}

const isNetworkReadyForRequest = (context: IEnhancedRequestContext) => {
  const { networkStatus } = store.getState().vaultGlobal;
  const { method } = context.originalRequest;
  return (
    networkStatus === 'idle' ||
    (networkStatus === 'error' &&
      // Chain identity reads the current wallet selection without using the RPC.
      (method === 'eth_chainId' || NETWORK_RECOVERY_METHODS.has(method)))
  );
};

// Global request coordination to prevent multiple popups
class RequestCoordinator {
  private static instance: RequestCoordinator;
  private activePopupRequest: Promise<any> | null = null;
  private activePopupRoute: MethodRoute | null = null;
  private activePopupOrigin: string | null = null;
  private popupGuards = new WeakMap<
    IEnhancedRequestContext,
    () => Promise<void>
  >();
  private requestExecutor: RequestExecutor | null = null;
  private requestQueue: IQueuedRequest[] = [];

  static getInstance(): RequestCoordinator {
    if (!RequestCoordinator.instance) {
      RequestCoordinator.instance = new RequestCoordinator();
    }
    return RequestCoordinator.instance;
  }

  // Set the request executor function to avoid circular dependencies
  setRequestExecutor(executor: RequestExecutor): void {
    this.requestExecutor = executor;
  }

  async coordinatePopupRequest(
    context: IEnhancedRequestContext,
    popupFunction: () => Promise<any>,
    explicitRoute?: MethodRoute
  ): Promise<any> {
    assertRequestActive(context.originalRequest.signal);
    // Use explicit route if provided, otherwise fall back to context route
    const currentRoute = explicitRoute || context.methodConfig.popupRoute;

    // If there's already an active popup request, check for deduplication
    if (this.activePopupRequest) {
      // For connection popups, return the existing popup's result instead of rejecting
      if (
        this.activePopupRoute === currentRoute &&
        this.activePopupOrigin === context.originalRequest.host &&
        currentRoute === MethodRoute.Connect
      ) {
        console.log(
          '[RequestCoordinator] Duplicate connection request detected, returning existing popup result'
        );
        try {
          // Wait for the existing popup to complete and return its result
          return await this.activePopupRequest;
        } catch (error) {
          // If the existing popup was rejected, throw the same error
          throw error;
        }
      }

      // If it's the same route (but not connection), reject with specific error
      if (this.activePopupRoute === currentRoute) {
        throw cleanErrorStack(
          ethErrors.provider.userRejectedRequest(
            `Duplicate ${currentRoute} request - another ${currentRoute} popup is already active`
          )
        );
      }
      // Different route, queue this one
      return new Promise((resolve, reject) => {
        const signal = context.originalRequest.signal;
        const scoped = getMessageSignGrantReplacement(signal);
        const removeAndReject = (error: unknown) => {
          const index = this.requestQueue.indexOf(entry);
          if (index === -1) return;
          this.requestQueue.splice(index, 1);
          entry.dispose();
          reject(error);
        };
        const onAbort = () => removeAndReject(requestCancelledError());
        const timer = setTimeout(
          () =>
            removeAndReject(
              cleanErrorStack(
                ethErrors.provider.userRejectedRequest(
                  'Request timed out - another popup is active'
                )
              )
            ),
          REQUEST_QUEUE_TIMEOUT_MS
        );
        const entry = {
          context,
          resolve,
          reject,
          dispose: () => {
            clearTimeout(timer);
            if (scoped) signal?.removeEventListener('abort', onAbort);
          },
        };
        this.requestQueue.push(entry);
        if (scoped) signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    // Execute the popup request
    this.activePopupRequest = this.executePopupRequest(context, popupFunction);
    this.activePopupRoute = currentRoute;
    this.activePopupOrigin = context.originalRequest.host;

    try {
      const result = await this.activePopupRequest;
      return result;
    } catch (error) {
      throw error;
    } finally {
      // Clean up active request tracking
      this.activePopupRequest = null;
      this.activePopupRoute = null;
      this.activePopupOrigin = null;

      // Process next request in queue
      this.processQueue();
    }
  }

  private async executePopupRequest(
    context: IEnhancedRequestContext,
    popupFunction: () => Promise<any>
  ): Promise<any> {
    try {
      // A prior approved popup can respond before its window disappears.
      // Wait inside the held slot, but do not delay terminal popup results.
      await waitForExternalWalletClosure(context.originalRequest.signal);
      assertRequestActive(context.originalRequest.signal);
      // This trusted guard runs once, inside the held popup slot, only when the
      // request reaches an actual opening attempt. It may warn before approval
      // without recursively entering the coordinator or counting bad payloads.
      const guard = this.popupGuards.get(context);
      this.popupGuards.delete(context);
      if (guard) await guard();
      assertRequestActive(context.originalRequest.signal);
      checkZksysPolicy(context);
      return await popupFunction();
    } catch (error) {
      throw error;
    }
  }

  registerPopupGuard(
    context: IEnhancedRequestContext,
    guard: () => Promise<void>
  ): () => void {
    this.popupGuards.set(context, guard);
    return () => {
      if (this.popupGuards.get(context) === guard) {
        this.popupGuards.delete(context);
      }
    };
  }

  private processQueue(): void {
    const nextRequest = this.requestQueue[0];
    if (!nextRequest) return;

    // Preserve queue order and the same network admission as fresh requests.
    if (!isNetworkReadyForRequest(nextRequest.context)) {
      // Network is not ready, check again later
      setTimeout(() => this.processQueue(), 100);
      return;
    }

    // Process the next request in the queue
    this.requestQueue.shift();
    if (nextRequest) {
      nextRequest.dispose();
      if (!this.requestExecutor) {
        nextRequest.reject(
          cleanErrorStack(
            ethErrors.rpc.internal('Request pipeline not properly initialized')
          )
        );
        return;
      }

      // Re-execute the original request with current state
      // This ensures all middleware checks run with current auth/network state
      const { originalRequest } = nextRequest.context;

      // Add delay to ensure previous popup is fully closed
      setTimeout(() => {
        if (
          originalRequest.signal?.aborted &&
          getMessageSignGrantReplacement(originalRequest.signal)
        ) {
          nextRequest.reject(requestCancelledError());
          return;
        }
        this.requestExecutor(
          originalRequest.host,
          {
            method: originalRequest.method,
            params: originalRequest.params,
            network: originalRequest.network,
          },
          { sender: originalRequest.sender, signal: originalRequest.signal }
        )
          .then(nextRequest.resolve)
          .catch(nextRequest.reject);
      }, 100);
    }
  }

  // Method to check if coordinator is busy (for debugging)
  isActive(): boolean {
    return this.activePopupRequest !== null;
  }

  // Method to clear all queued requests (used when network operations are cancelled)
  clearQueue(): void {
    while (this.requestQueue.length > 0) {
      const request = this.requestQueue.shift();
      if (request) {
        request.dispose();
        request.reject(
          cleanErrorStack(
            ethErrors.provider.userRejectedRequest(
              'Request cancelled due to network operation cancellation'
            )
          )
        );
      }
    }
  }
}

const requestCoordinator = RequestCoordinator.getInstance();

// Export for use in method handlers
export { requestCoordinator };

export type NextFunction = () => Promise<any>;
export type Middleware = (
  context: IEnhancedRequestContext,
  next: NextFunction
) => Promise<any>;

// Limits include queued and executing requests, including read-only RPC calls.
export const MAX_REQUESTS_PER_ORIGIN = DAPP_REQUEST_LIMITS.requestsPerOrigin;
export const MAX_PENDING_REQUESTS = DAPP_REQUEST_LIMITS.pendingRequests;
export const REQUEST_QUEUE_TIMEOUT_MS = 30_000;
export const NETWORK_READY_TIMEOUT_MS = 15_000;

interface IQueuedRequest {
  context: IEnhancedRequestContext;
  dispose: () => void;
  reject: (error: any) => void;
  resolve: (value: any) => void;
}

export class RequestPipeline {
  private middlewares: Middleware[] = [];
  private isProcessing = false;
  private requestQueue: IQueuedRequest[] = [];
  private pendingByOrigin = new Map<string, number>();
  private pendingCount = 0;
  private lastOrigin = '';

  use(middleware: Middleware): RequestPipeline {
    this.middlewares.push(middleware);
    return this;
  }

  async execute(context: IEnhancedRequestContext): Promise<any> {
    assertRequestActive(context.originalRequest.signal);
    checkZksysPolicy(context);
    const origin = context.originalRequest.host;
    const originCount = this.pendingByOrigin.get(origin) || 0;
    if (
      originCount >= MAX_REQUESTS_PER_ORIGIN ||
      this.pendingCount >= MAX_PENDING_REQUESTS
    ) {
      throw ethErrors.rpc.custom({
        code: -32005,
        message:
          'Too many pending wallet requests. Wait for an existing request to finish.',
      });
    }
    // A saturated origin is rejected before parsing more data. Otherwise
    // validate before admission/queues, network changes or approvals.
    assertDappRequestWorkBudget({
      method: context.originalRequest.method,
      params: context.originalRequest.params,
    });
    const grant = watchConnectedMessageSignGrant(context.originalRequest);
    if (grant) context.originalRequest.signal = grant.signal;
    this.pendingByOrigin.set(origin, originCount + 1);
    this.pendingCount += 1;
    try {
      return await this.executeAdmitted(context);
    } finally {
      grant?.dispose();
      const remaining = (this.pendingByOrigin.get(origin) || 1) - 1;
      if (remaining) this.pendingByOrigin.set(origin, remaining);
      else this.pendingByOrigin.delete(origin);
      this.pendingCount -= 1;
    }
  }

  private async executeAdmitted(
    context: IEnhancedRequestContext
  ): Promise<any> {
    assertRequestActive(context.originalRequest.signal);
    const { methodConfig } = context;
    const canBypassQueue =
      !methodConfig.hasPopup &&
      !methodConfig.isBlocking &&
      !methodConfig.requiresAuth &&
      !methodConfig.requiresConnection;
    // A stalled public RPC must not acquire the slot used to serialize approvals.
    if (canBypassQueue) return this.runMiddlewares(context);

    if (this.isProcessing) {
      return new Promise((resolve, reject) => {
        const signal = context.originalRequest.signal;
        const removeAndReject = (error: any) => {
          const index = this.requestQueue.indexOf(entry);
          if (index === -1) return;
          this.requestQueue.splice(index, 1);
          entry.dispose();
          reject(error);
        };
        const onAbort = () => removeAndReject(requestCancelledError());
        const timer = setTimeout(
          () =>
            removeAndReject(
              ethErrors.provider.userRejectedRequest(
                'Request timed out waiting for another wallet request. Please try again.'
              )
            ),
          REQUEST_QUEUE_TIMEOUT_MS
        );
        const entry: IQueuedRequest = {
          context,
          resolve,
          reject,
          dispose: () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
          },
        };
        this.requestQueue.push(entry);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    this.isProcessing = true;
    this.lastOrigin = context.originalRequest.host;
    try {
      return await this.runMiddlewares(context);
    } finally {
      this.isProcessing = false;
      this.processNextRequest();
    }
  }

  private async runMiddlewares(context: IEnhancedRequestContext): Promise<any> {
    let index = 0;
    const next = async (): Promise<any> => {
      assertRequestActive(context.originalRequest.signal);
      if (index >= this.middlewares.length)
        throw new Error('No handler found for request');
      return this.middlewares[index++](context, next);
    };
    return next();
  }

  private processNextRequest(): void {
    if (!this.requestQueue.length) return;
    // Let another origin proceed before draining a burst from the same site.
    const otherOrigin = this.requestQueue.findIndex(
      (entry) => entry.context.originalRequest.host !== this.lastOrigin
    );
    const [entry] = this.requestQueue.splice(
      otherOrigin === -1 ? 0 : otherOrigin,
      1
    );
    entry.dispose();
    this.executeAdmitted(entry.context).then(entry.resolve, entry.reject);
  }

  getQueueLength(): number {
    return this.requestQueue.length;
  }
  isCurrentlyProcessing(): boolean {
    return this.isProcessing;
  }
  getQueuedMethods(): string[] {
    return this.requestQueue.map(
      (entry) => entry.context.originalRequest.method
    );
  }
}

export const networkStatusMiddleware: Middleware = async (context, next) => {
  assertRequestActive(context.originalRequest.signal);
  if (!isNetworkReadyForRequest(context)) {
    await new Promise<void>((resolve, reject) => {
      const signal = context.originalRequest.signal;
      const cleanup = () => {
        clearInterval(interval);
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(requestCancelledError());
      };
      const interval = setInterval(() => {
        if (isNetworkReadyForRequest(context)) {
          cleanup();
          resolve();
        }
      }, 100);
      const timeout = setTimeout(() => {
        cleanup();
        reject(
          ethErrors.rpc.internal(
            'Wallet network is still changing. Please retry when the network is ready.'
          )
        );
      }, NETWORK_READY_TIMEOUT_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
  // A request can wait behind another approval or a network change.
  checkZksysPolicy(context);
  return next();
};

// Middleware: Hardware Wallet Check
export const hardwareWalletMiddleware: Middleware = async (context, next) => {
  const { vault } = store.getState();
  const { activeAccount, accounts } = vault;
  const activeAccountData = accounts[activeAccount.type]?.[activeAccount.id];

  // Check if active account exists
  if (!activeAccountData) {
    console.error('[hardwareWalletMiddleware] Active account not found');
    throw new Error('Active account not found');
  }

  // Check if using hardware wallet
  const isHardwareWallet =
    activeAccountData.isTrezorWallet || activeAccountData.isLedgerWallet;

  // Use helper method to check if method is allowed for hardware wallet
  const method = context.originalRequest.method;
  if (!isMethodAllowedForHardwareWallet(method) && isHardwareWallet) {
    console.error('[Pipeline] Hardware wallet restriction:', method);
    throw ethErrors.provider.custom({
      code: 4874,
      message:
        'Hardware wallets cannot interact with this request. Please switch to a different account.',
    });
  }

  return next();
};

// Middleware: Network Compatibility Check
export const networkCompatibilityMiddleware: Middleware = async (
  context,
  next
) => {
  const { vault } = store.getState();
  const { isBitcoinBased } = vault;
  const { methodConfig, originalRequest } = context;
  const { dapp } = getController();

  // Check network preferences and enforcement from method config
  const networkPreference = methodConfig.networkPreference;
  const networkEnforcement = methodConfig.networkEnforcement;

  // If method doesn't care about network type or never enforces, continue
  if (
    networkPreference === NetworkPreference.Any ||
    networkEnforcement === NetworkEnforcement.Never
  ) {
    return next();
  }

  // Check if we should enforce based on the enforcement type
  let shouldEnforce = false;

  if (networkEnforcement === NetworkEnforcement.Always) {
    // Always enforce network preference
    shouldEnforce = true;
  } else if (networkEnforcement === NetworkEnforcement.BeforeConnection) {
    // Only enforce if this is a connection-establishing method and not yet connected
    shouldEnforce =
      methodRequiresConnection(originalRequest.method) &&
      !dapp.isConnected(originalRequest.host);
  } else {
    // NetworkEnforcement.Never or any other case - don't enforce
    shouldEnforce = false;
  }

  if (!shouldEnforce) {
    return next();
  }

  // Check if we're on the wrong network type
  const needsEVM =
    networkPreference === NetworkPreference.EVM && isBitcoinBased;
  const needsUTXO =
    networkPreference === NetworkPreference.UTXO && !isBitcoinBased;

  if (needsEVM || needsUTXO) {
    console.log(
      '[Pipeline] Network type mismatch for request: ',
      originalRequest.method,
      ' enforcing network switch...'
    );

    try {
      // Use the standard network switching UI with disabled current network type
      // This provides better UX by letting users choose their preferred network
      const targetNetworkType = needsEVM ? 'ethereum' : 'syscoin';
      const currentNetworkType = needsEVM ? 'syscoin' : 'ethereum';
      await requestCoordinator.coordinatePopupRequest(
        context,
        () =>
          popupPromise({
            signal: context.originalRequest.signal,
            sender: context.originalRequest.sender,
            host: originalRequest.host,
            route: MethodRoute.SwitchNetwork,
            eventName: 'switchNetwork',
            data: {
              disabledNetworkType: currentNetworkType, // Disable current type to force switch
              forceNetworkType: targetNetworkType, // Force selection of target type
              isTypeSwitch: true, // Indicate this is a network type switch, not just network switch
            },
          }),
        MethodRoute.SwitchNetwork // Explicit route parameter
      );

      // Network has been switched, continue with the request
    } catch (error) {
      throw cleanErrorStack(
        ethErrors.provider.unauthorized(
          `${originalRequest.method} requires ${
            needsEVM ? 'an EVM-compatible' : 'a Bitcoin/UTXO'
          } network. Network switch was cancelled.`
        )
      );
    }

    // A competing network switch can supersede this one. setActiveNetwork
    // reports that cancellation as a fulfilled result so the popup can close,
    // therefore verify the live network type before allowing the request to
    // continue.
    const { isBitcoinBased: isBitcoinBasedAfterSwitch } =
      store.getState().vault;
    const switchCompleted = needsEVM
      ? !isBitcoinBasedAfterSwitch
      : isBitcoinBasedAfterSwitch;

    if (!switchCompleted) {
      throw cleanErrorStack(
        ethErrors.provider.unauthorized(
          `${originalRequest.method} requires ${
            needsEVM ? 'an EVM-compatible' : 'a Bitcoin/UTXO'
          } network. Network switch did not complete.`
        )
      );
    }
  }

  return next();
};

// Middleware: Network Type Switch for changeUTXOEVM
export const utxoEvmSwitchMiddleware: Middleware = async (context, next) => {
  const { originalRequest } = context;

  // Only handle changeUTXOEVM and sys_switchChain methods
  if (
    !originalRequest.method.includes('changeUTXOEVM') &&
    originalRequest.method !== 'sys_switchChain'
  ) {
    return next();
  }

  const { vault, vaultGlobal } = store.getState();
  const { isBitcoinBased } = vault;
  const { networks } = vaultGlobal;
  const { dapp } = getController();

  let normalized: ReturnType<typeof normalizeDappModeRequest>;
  try {
    normalized = normalizeDappModeRequest(
      originalRequest.method,
      originalRequest.params
    );
  } catch {
    throw cleanErrorStack(ethErrors.rpc.invalidParams('chainId is required'));
  }
  const { chainId, kind: newChainValue } = normalized;

  // Validate prefix matches current network type
  const validatePrefixAndCurrentChain = requiresDappModeSwitch(
    normalized,
    isBitcoinBased ? 'syscoin' : 'ethereum'
  );

  const targetNetwork =
    networks[newChainValue.toLowerCase()]?.[Number(chainId)];

  if (!targetNetwork) {
    throw cleanErrorStack(
      ethErrors.provider.unauthorized('Network does not exist')
    );
  }
  // Early exit: if sys_switchChain targeting the already-active UTXO chain, skip popup
  if (
    originalRequest.method === 'sys_switchChain' &&
    isBitcoinBased &&
    store.getState().vault.activeNetwork.chainId === Number(chainId)
  ) {
    return next();
  }

  if (validatePrefixAndCurrentChain) {
    assertSupportedSyscoinNetwork(targetNetwork);
    const eventName =
      originalRequest.method === 'sys_switchChain'
        ? 'sys_switchChain'
        : 'change_UTXOEVM';

    await requestCoordinator.coordinatePopupRequest(
      context,
      () =>
        popupPromise({
          signal: context.originalRequest.signal,
          sender: context.originalRequest.sender,
          host: originalRequest.host,
          route: MethodRoute.SwitchUtxoEvm,
          eventName,
          data: {
            newNetwork: targetNetwork,
            newChainValue: newChainValue,
          },
        }),
      MethodRoute.SwitchUtxoEvm
    );
  }

  // Check if we're switching between UTXO and EVM network types
  const isTargetNetworkBitcoinBased = newChainValue === 'syscoin';
  const isNetworkTypeSwitch = isBitcoinBased !== isTargetNetworkBitcoinBased;

  if (isNetworkTypeSwitch && dapp.get(originalRequest.host)) {
    // Network type is changing (UTXO <-> EVM), the dapp's connected account
    // will be invalid for the new network type, so disconnect it
    console.log(
      `[Pipeline] Network type switch detected for ${originalRequest.host}, disconnecting dapp`
    );
    await dapp.revoke(originalRequest.host, {
      allowAlreadyDisconnected: false,
    });

    // The dapp is now disconnected. Let the pipeline continue so
    // connectionMiddleware can handle reconnection if needed
  }

  return next();
};

// Middleware: Connection Check with URL Blacklist
export const connectionMiddleware: Middleware = async (context, next) => {
  const { dapp } = getController();
  const { vault } = store.getState();
  const { isBitcoinBased, activeNetwork } = vault;
  const { originalRequest } = context;

  // Use helper method to check if method requires connection
  if (methodRequiresConnection(originalRequest.method)) {
    const isConnected = dapp.isConnected(originalRequest.host);

    if (!isConnected) {
      // Capability discovery cannot authorize a site or trigger a connection.
      if (originalRequest.method === 'wallet_getCapabilities')
        throw cleanErrorStack(
          ethErrors.provider.unauthorized('Connect the account first.')
        );
      // Check if the dapp URL is blacklisted before allowing connection
      try {
        const blacklistResult = await blacklistService.checkUrl(
          originalRequest.host
        );

        if (blacklistResult.isBlacklisted) {
          // Log the blocked connection attempt
          console.error(
            `[ConnectionMiddleware] Blocked connection to blacklisted dapp: ${originalRequest.host}`,
            {
              reason: blacklistResult.reason,
              severity: blacklistResult.severity,
            }
          );

          // Throw error with user-friendly message
          throw cleanErrorStack(
            ethErrors.provider.unauthorized(
              `Connection blocked: ${
                blacklistResult.reason ||
                'This site has been flagged as potentially malicious'
              }. For your safety, connection has been denied.`
            )
          );
        }
      } catch (error) {
        // If it's already our blacklist error, re-throw it
        if (error.message?.includes('Connection blocked:')) {
          throw error;
        }
        // Otherwise, log the error but continue (fail open rather than fail closed)
        console.error(
          '[ConnectionMiddleware] Error checking URL blacklist:',
          error
        );
      }

      // Not connected and not blacklisted - open connection popup
      try {
        await requestCoordinator.coordinatePopupRequest(
          context,
          () =>
            popupPromise({
              signal: context.originalRequest.signal,
              sender: context.originalRequest.sender,
              host: originalRequest.host,
              route: MethodRoute.Connect, // Always use Connect route for connection
              eventName: 'connect', // Always use connect event for connection
              data: {
                chain: isBitcoinBased
                  ? INetworkType.Syscoin
                  : INetworkType.Ethereum,
                chainId: activeNetwork.chainId,
              },
            }),
          MethodRoute.Connect // Explicit route parameter
        );

        // Connection successful - clear cached provider state
        // This ensures methods like eth_accounts return fresh data after connection
        clearProviderCache();

        // Connection successful, continue to method handler
        // The method handler will return the appropriate result
      } catch (error) {
        throw cleanErrorStack(
          ethErrors.provider.unauthorized('Connection required')
        );
      }
    }
  }

  // A request which began disconnected can bind its newly approved grant.
  const grant = watchConnectedMessageSignGrant(originalRequest);
  if (!grant) return next();
  originalRequest.signal = grant.signal;
  try {
    return await next();
  } finally {
    grant.dispose();
  }
};

// Helper functions for account switching middleware
const extractEvmAddressFromParams = (
  method: string,
  params: any[]
): string | undefined => {
  if (isDappEncryptionMethod(method)) {
    const address = params?.[method === 'eth_decrypt' ? 1 : 0];
    const request =
      typeof address === 'string' &&
      readDappEncryptionRequest(method, params, address);
    if (!request)
      throw cleanErrorStack(
        ethErrors.rpc.invalidParams('Invalid encryption request')
      );
    return request.address;
  }

  // Handle eth_sendTransaction
  if (method === 'eth_sendTransaction' && params?.[0]?.from) {
    return params[0].from;
  }

  // Handle EIP-5792 batch calls
  if (method === 'wallet_sendCalls' && params?.[0]?.from) {
    return params[0].from;
  }

  if (method === 'personal_sign') return getPersonalSignParams(params)?.address;

  // Handle signing methods
  if (
    (method === 'eth_sign' || method.startsWith('eth_signTypedData')) &&
    params?.length >= 2
  ) {
    // Check both parameters for address format
    const addr1 = params[0];
    const addr2 = params[1];

    // EVM addresses start with 0x and are 42 chars
    if (
      addr1 &&
      typeof addr1 === 'string' &&
      addr1.startsWith('0x') &&
      addr1.length === 42
    ) {
      return addr1;
    } else if (
      addr2 &&
      typeof addr2 === 'string' &&
      addr2.startsWith('0x') &&
      addr2.length === 42
    ) {
      return addr2;
    }
  }

  return undefined;
};

const findAccountByAddress = (
  address: string,
  accounts: any
): { account: any; accountType: KeyringAccountType } | null => {
  const addressLower = address.toLowerCase();

  for (const accountType of Object.keys(accounts) as KeyringAccountType[]) {
    const accountsOfType = accounts[accountType];
    if (accountsOfType) {
      for (const [accountId, accountData] of Object.entries(accountsOfType)) {
        const account = accountData as any;
        if (account.address && account.address.toLowerCase() === addressLower) {
          return {
            account: { ...account, id: parseInt(accountId) },
            accountType,
          };
        }
      }
    }
  }

  return null;
};

const promptAccountSwitch = async (
  context: IEnhancedRequestContext,
  targetAccount: any,
  targetAccountType: KeyringAccountType
): Promise<void> => {
  await requestCoordinator.coordinatePopupRequest(
    context,
    () =>
      popupPromise({
        signal: context.originalRequest.signal,
        sender: context.originalRequest.sender,
        host: context.originalRequest.host,
        route: MethodRoute.ChangeActiveConnectedAccount,
        eventName: 'changeActiveConnected',
        data: {
          // Popup data is serialized into its URL. Never forward a vault record,
          // including encrypted keys or unrelated account metadata, to that URL.
          connectedAccount: {
            id: targetAccount.id,
            address: targetAccount.address,
            ...(typeof targetAccount.label === 'string'
              ? { label: targetAccount.label }
              : {}),
          },
          accountType: targetAccountType,
        },
      }),
    MethodRoute.ChangeActiveConnectedAccount
  );
};

const syncDappAccountAfterSelection = async (
  host: string,
  targetAccount: any,
  targetAccountType: KeyringAccountType,
  expectedContext: IDAppAccountSelectionContext,
  signal?: AbortSignal
): Promise<void> => {
  const { dapp } = getController();
  const connection = dapp.get(host);
  if (
    connection?.accountId === targetAccount.id &&
    connection.accountType === targetAccountType
  ) {
    return;
  }

  await dapp.changeAccount(
    host,
    targetAccount.id,
    targetAccountType,
    expectedContext,
    getMessageSignGrantReplacement(signal)
  );
};

// Middleware: Account Switching for Blocking Methods
export const accountSwitchingMiddleware: Middleware = async (context, next) => {
  const { methodConfig, originalRequest } = context;

  // Only check for blocking methods that require connection
  if (!methodConfig.isBlocking || !methodConfig.requiresConnection) {
    return next();
  }

  const { dapp } = getController();
  const { vault } = store.getState();
  const { activeAccount, accounts } = vault;

  // Safety check: ensure active account exists
  if (
    !accounts[activeAccount.type] ||
    !accounts[activeAccount.type]?.[activeAccount.id]
  ) {
    console.error('[Pipeline] Active account not found:', activeAccount);
    throw cleanErrorStack(
      ethErrors.provider.unauthorized(
        'Active account not found. Please select a valid account.'
      )
    );
  }

  if (
    frameSiteNetwork(vault.activeNetwork) &&
    dapp.get(originalRequest.host)?.accountType === 'HDAccount'
  ) {
    // Frame senders are derived per chain. A site must never select an HD
    // wallet by supplying a base EOA in place of its approved sender.
    const grant = dapp.get(originalRequest.host);
    if (
      grant.accountId !== activeAccount.id ||
      grant.accountType !== activeAccount.type
    )
      throw cleanErrorStack(
        ethErrors.provider.unauthorized('Select the connected account first.')
      );
    return next();
  }

  // Check if the request has a 'from' address that we need to validate
  const requiredFromAddress = extractEvmAddressFromParams(
    originalRequest.method,
    originalRequest.params
  );

  // PSBT proprietary address/path metadata is untrusted. UTXO requests stay
  // bound to the site's selected account; the signer authenticates each input.

  // If we have a required from address, validate it exists and switch to it if needed
  if (requiredFromAddress) {
    const accountInfo = findAccountByAddress(requiredFromAddress, accounts);

    // If the required address doesn't exist in the wallet, throw clear error
    if (!accountInfo) {
      throw cleanErrorStack(
        ethErrors.provider.unauthorized(
          `The address ${requiredFromAddress} is not available in this wallet. It may have been removed or the wallet may have been reinstalled. Please reconnect with a valid account.`
        )
      );
    }

    if (
      isDappEncryptionMethod(originalRequest.method) &&
      !supportsDappEncryptionAccount({
        ...accountInfo.account,
        type: accountInfo.accountType,
      })
    )
      throw cleanErrorStack(
        ethErrors.provider.unsupportedMethod('Unsupported method')
      );

    // The popup approves this identity. The same slot can be reused before
    // its response reaches the durable permission update.
    const expectedContext = Object.freeze({
      address: accountInfo.account.address,
      network: Object.freeze({ ...vault.activeNetwork }),
      xpub: accountInfo.account.xpub,
    });

    // A connected site may request another wallet-owned account. Changing the
    // site's provider-visible account always requires explicit selection
    // consent, even when that account is already globally active.
    const activeAccountData = accounts[activeAccount.type]?.[activeAccount.id];
    const isRequiredAccountActive =
      activeAccountData?.address.toLowerCase() ===
      requiredFromAddress.toLowerCase();
    const dappConnection = dapp.get(originalRequest.host);
    const isRequiredAccountConnected =
      dappConnection?.accountId === accountInfo.account.id &&
      dappConnection.accountType === accountInfo.accountType;
    if (!isRequiredAccountActive || !isRequiredAccountConnected) {
      console.log(
        '[Pipeline] Transaction requires switching to address:',
        requiredFromAddress
      );

      try {
        await promptAccountSwitch(
          context,
          accountInfo.account,
          accountInfo.accountType
        );
      } catch (error) {
        throw cleanErrorStack(
          ethErrors.provider.unauthorized(
            'Must switch to the required account for this operation'
          )
        );
      }
    }

    // Synchronize the site's single provider-visible account with the account
    // that will sign, including when it was already globally active.
    await syncDappAccountAfterSelection(
      originalRequest.host,
      accountInfo.account,
      accountInfo.accountType,
      expectedContext,
      originalRequest.signal
    );
    return next();
  }

  // Original logic for DApp connected account validation
  const account = dapp.getAccount(originalRequest.host);
  if (!account) {
    // Not connected, connection middleware should have handled this
    return next();
  }

  // Capture state atomically to prevent race conditions
  const currentVaultState = store.getState().vault;
  const activeAccountData =
    currentVaultState.accounts[currentVaultState.activeAccount.type]?.[
      currentVaultState.activeAccount.id
    ];

  if (activeAccountData?.address === account.address) {
    // Already on the correct account
    return next();
  }

  console.log(
    '[Pipeline] Blocking method requires switching to connected account...'
  );

  const dappConnection = dapp.get(originalRequest.host);
  if (!dappConnection) {
    throw cleanErrorStack(
      ethErrors.provider.unauthorized(
        'Connected account metadata is unavailable for this operation'
      )
    );
  }

  try {
    await promptAccountSwitch(context, account, dappConnection.accountType);
  } catch (error) {
    throw cleanErrorStack(
      ethErrors.provider.unauthorized(
        'Must switch to connected account for this operation'
      )
    );
  }

  return next();
};

// Middleware: Authentication Check
export const authenticationMiddleware: Middleware = async (context, next) => {
  const { methodConfig, originalRequest } = context;
  // Skip auth check if:
  // 1. Method doesn't require authentication
  // 2. Method has its own popup (router will handle auth within that popup for better UX)
  //    - This prevents opening separate login popup before connection popup
  //    - The popup route (like connect-wallet) handles authentication internally
  // 3. Wallet is already unlocked

  const requiresAuth = methodConfig.requiresAuth;
  const hasPopup = methodConfig.hasPopup;
  const controller = getController();
  const isUnlocked = controller.wallet.isUnlocked();

  if (!requiresAuth || hasPopup || isUnlocked) {
    return next();
  }

  try {
    // Open login popup
    await requestCoordinator.coordinatePopupRequest(
      context,
      () =>
        popupPromise({
          signal: context.originalRequest.signal,
          sender: context.originalRequest.sender,
          host: originalRequest.host,
          route: MethodRoute.Login,
          eventName: 'login',
          data: {
            host: originalRequest.host,
            eventName: 'login',
          },
        }),
      MethodRoute.Login // Explicit route parameter
    );

    // Wallet should now be unlocked, continue with the request
    return next();
  } catch (error) {
    throw cleanErrorStack(
      ethErrors.provider.unauthorized('Authentication cancelled')
    );
  }
};

// Middleware: Popup Optimization - Skip unnecessary popups
export const popupOptimizationMiddleware: Middleware = async (
  context,
  next
) => {
  const { methodConfig, originalRequest } = context;
  const { method, host, params } = originalRequest;

  // Only process methods that have popups
  if (!methodConfig.hasPopup) {
    return next();
  }

  const { dapp } = getController();
  const { vault } = store.getState();
  const methodName = method.split('_')[1] || method;

  // Check if we can skip the popup for this method
  switch (methodName) {
    case 'ENABLE':
    case 'requestAccounts':
      // Skip connect popup if already connected
      if (dapp.isConnected(host)) {
        const account = dapp.getAccount(host);
        if (account) {
          // Return the expected result without showing popup
          if (
            methodName === 'requestAccounts' ||
            method === 'eth_requestAccounts'
          ) {
            return [account.address];
          }
          // For ENABLE, return the connected account
          return projectWalletAccount(account);
        }
      }
      break;

    case 'requestPermissions':
      // Check if permissions already exist
      const requestedPermissions = params?.[0] || {};
      const hasEthAccounts = 'eth_accounts' in requestedPermissions;

      if (hasEthAccounts && dapp.isConnected(host)) {
        // Already have account permissions, return current permissions
        const account = dapp.getAccount(host);
        const dappInfo = dapp.get(host);

        if (account && dappInfo) {
          return projectDappPermissions(
            host,
            account.address,
            dappInfo.date,
            vault && !vault.isBitcoinBased
              ? [vault.activeNetwork.chainId]
              : undefined
          );
        }
      }
      break;

    case 'switchEthereumChain':
      // Already handled by middleware, but double-check
      const targetChainId = Number(params?.[0]?.chainId);
      if (
        !vault.isBitcoinBased &&
        vault.activeNetwork.chainId === targetChainId
      ) {
        return null; // Already on correct chain
      }
      break;

    case 'addEthereumChain':
      // Check if chain already exists
      const chainConfig = params?.[0];
      if (chainConfig?.chainId) {
        const chainId = Number(chainConfig.chainId);
        const { vaultGlobal } = store.getState();

        // Check if we're trying to add the current network
        if (!vault.isBitcoinBased && vault.activeNetwork.chainId === chainId) {
          // Network already active, no need to add
          return null;
        }

        // Check if chain exists in available networks
        const ethereumNetworks = vaultGlobal.networks?.ethereum || {};
        const chainExists = ethereumNetworks[chainId] !== undefined;

        if (chainExists) {
          // Chain already exists, no need to add
          return null;
        }
      }
      break;

    case 'watchAsset':
      // Check if asset already exists
      const assetParams = params?.[0];
      let requestedTokenId: string | undefined;
      if (assetParams?.type === 'ERC1155') {
        try {
          requestedTokenId = normalizeNftTokenId(assetParams.options?.tokenId);
        } catch {
          throw cleanErrorStack(
            ethErrors.rpc.invalidParams('Invalid token id')
          );
        }
      }
      if (assetParams?.options?.address) {
        const activeAccount = vault.activeAccount;
        const { accountAssets } = vault;

        if (activeAccount && accountAssets) {
          const accountAsset =
            accountAssets[activeAccount.type]?.[activeAccount.id];

          if (accountAsset && accountAsset.ethereum) {
            const assetExists = accountAsset.ethereum.some((asset: any) => {
              if (
                asset.chainId !== vault.activeNetwork.chainId ||
                asset.contractAddress?.toLowerCase() !==
                  assetParams.options.address.toLowerCase()
              )
                return false;
              if (requestedTokenId === undefined) return true;
              if (asset.tokenStandard !== 'ERC-1155') return false;
              try {
                return normalizeNftTokenId(asset.tokenId) === requestedTokenId;
              } catch {
                return false;
              }
            });

            if (assetExists) {
              // Asset already added
              return true;
            }
          }
        }
      }
      break;

    case 'changeAccount':
      // Check if we're already using the requested account
      if (params && dapp.isConnected(host)) {
        const requestedAccountId = params[0]?.currentAccountId;
        const requestedAccountType = params[0]?.currentAccountType;
        const dappInfo = dapp.get(host);

        if (
          dappInfo &&
          requestedAccountId !== undefined &&
          requestedAccountType !== undefined &&
          dappInfo.accountId === requestedAccountId &&
          dappInfo.accountType === requestedAccountType
        ) {
          // Already using this account, no need to change
          // Return the expected format for changeAccount
          const account = dapp.getAccount(host);
          return projectWalletAccount(account);
        }
      }
      break;

    // For sign/send methods, we always need user approval
    // So we don't skip these popups
  }

  // Continue to next middleware (popup will be shown)
  return next();
};

// Middleware: Blacklist Checking for Transaction Methods
export const blacklistCheckingMiddleware: Middleware = async (
  context,
  next
) => {
  const { originalRequest } = context;

  const assertTargetsAllowed = async (
    targets: IEvmCallBlacklistTarget[],
    contextLabel: string
  ) => {
    for (const target of targets) {
      const blacklistResult = await blacklistService.checkAddress(
        target.address
      );

      if (
        blacklistResult.isBlacklisted &&
        (blacklistResult.severity === 'critical' ||
          blacklistResult.severity === 'high')
      ) {
        console.warn('[Blacklist] EVM call blocked:', {
          address: target.address,
          context: contextLabel,
          method: target.method,
          reason: blacklistResult.reason,
          severity: blacklistResult.severity,
          type: target.type,
        });

        let errorMessage: string;
        if (target.type === 'approval') {
          errorMessage = `Token approval blocked (${target.method}): ${
            blacklistResult.reason || 'The spender address is blacklisted'
          }. Severity: ${
            blacklistResult.severity
          }. This could be an attempt to steal your tokens.`;
        } else if (target.type === 'token-recipient') {
          errorMessage = `Token transfer blocked: ${
            blacklistResult.reason || 'The recipient address is blacklisted'
          }. Severity: ${
            blacklistResult.severity
          }. Please verify the token recipient address before proceeding.`;
        } else {
          errorMessage = `Transaction blocked: ${
            blacklistResult.reason || 'This address is blacklisted'
          }. Severity: ${
            blacklistResult.severity
          }. Please verify the recipient address before proceeding.`;
        }

        throw cleanErrorStack(ethErrors.provider.unauthorized(errorMessage));
      }
    }
  };

  if (originalRequest.method === 'eth_sendTransaction') {
    const txParams = originalRequest.params?.[0];
    if (txParams) {
      const controller = getController().wallet;
      await assertTargetsAllowed(
        await getBlacklistTargetsForEvmCallWithContractType({
          controller,
          data: txParams.data || txParams.input,
          to: txParams.to,
          web3Provider: controller.ethereumTransaction.web3Provider,
        }),
        originalRequest.method
      );
    }
  }

  if (originalRequest.method === 'wallet_sendCalls') {
    const calls = originalRequest.params?.[0]?.calls;
    if (Array.isArray(calls)) {
      const controller = getController().wallet;
      for (let index = 0; index < calls.length; index += 1) {
        await assertTargetsAllowed(
          await getBlacklistTargetsForEvmCallWithContractType({
            controller,
            data: calls[index]?.data,
            to: calls[index]?.to,
            web3Provider: controller.ethereumTransaction.web3Provider,
          }),
          `wallet_sendCalls[${index}]`
        );
      }
    }
  }

  return next();
};

/** Frame requests must never fall through to an ordinary Ethereum signer. */
export const frameLaunchSigningMiddleware: Middleware = async (
  context,
  next
) => {
  const { method } = context.originalRequest;
  if (method === 'wallet_sendCalls' || isLegacyEvmDappSigningMethod(method)) {
    const { vault, vaultGlobal } = store.getState();
    const { activeNetwork, activeAccount, accounts } = vault;
    const profile = frameSiteNetwork(activeNetwork);
    if (
      profile &&
      (activeAccount.type === 'HDAccount' ||
        profile.chainId === 5757 ||
        getController().dapp.get(context.originalRequest.host)?.accountType ===
          'HDAccount')
    ) {
      checkZksysPolicy(context);
      const { host, params } = context.originalRequest;
      const { dapp } = getController();
      const grant = dapp.get(host);
      const address = dapp.getAccount(host)?.address;
      if (
        method !== 'eth_sendTransaction' &&
        method !== 'wallet_sendCalls' &&
        !isFrameWeb3Message(method)
      )
        throw cleanErrorStack(
          ethErrors.provider.unsupportedMethod('Use a supported Frame request.')
        );
      if (
        vault.isBitcoinBased ||
        vaultGlobal.activeSlip44 !== 60 ||
        !frameSiteOrigin(activeNetwork, host) ||
        !address ||
        !grant ||
        grant.accountType !== 'HDAccount' ||
        activeAccount.type !== grant.accountType ||
        activeAccount.id !== grant.accountId ||
        !isEvmDappSigningKey(
          'HDAccount',
          accounts.HDAccount?.[activeAccount.id]
        )
      )
        throw cleanErrorStack(
          ethErrors.provider.unauthorized(
            'Connect the selected Frame account first.'
          )
        );
      try {
        if (isFrameWeb3Message(method))
          readFrameWeb3Message(
            method,
            params ?? [],
            profile.chainId,
            host,
            address,
            profile.genesis
          );
        else if (method === 'wallet_sendCalls')
          normalizeFrameBatch(params ?? [], profile.chainId, address, {
            network: activeNetwork,
            origin: host,
          });
        else
          frameSiteCall(params ?? [], profile.chainId, address, {
            network: activeNetwork,
            origin: host,
          });
      } catch (error) {
        if (
          method === 'wallet_sendCalls' &&
          error instanceof Error &&
          'code' in error &&
          typeof error.code === 'number' &&
          [4100, 5700, 5710, 5740, -32602].includes(error.code)
        )
          throw cleanErrorStack(error);
        throw cleanErrorStack(
          ethErrors.rpc.invalidParams(
            isFrameWeb3Message(method)
              ? 'Check the signing request and selected Frame account.'
              : 'Invalid Frame transaction or sender.'
          )
        );
      }
      return next();
    }
    if (
      method !== 'wallet_sendCalls' &&
      !vault.isBitcoinBased &&
      vaultGlobal.activeSlip44 === 60 &&
      canReviewEvmDappRequest(method, activeNetwork, activeAccount.type) &&
      isEvmDappSigningKey(
        activeAccount.type,
        accounts[activeAccount.type]?.[activeAccount.id]
      )
    )
      return next();
    throw cleanErrorStack(
      ethErrors.provider.unsupportedMethod(
        legacyEvmSigningDisabledReason(activeNetwork)
      )
    );
  }
  return next();
};

// Reject ineligible batches before any network, connection or account prompts.
const batchSigningPolicyMiddleware: Middleware = (context, next) =>
  context.originalRequest.method === 'wallet_sendCalls'
    ? frameLaunchSigningMiddleware(context, next)
    : next();

// Create the default pipeline
export function createDefaultPipeline(): RequestPipeline {
  return new RequestPipeline()
    .use(networkStatusMiddleware) // Check network status first
    .use(spamFilterMiddleware) // Check spam filter early to block spam requests
    .use(batchSigningPolicyMiddleware)
    .use(hardwareWalletMiddleware)
    .use(networkCompatibilityMiddleware)
    .use(utxoEvmSwitchMiddleware) // Handle network switching
    .use(popupOptimizationMiddleware) // Skip unnecessary popups BEFORE auth/connection checks
    .use(authenticationMiddleware) // Auth check before connection
    .use(connectionMiddleware) // Connection after auth
    .use(accountSwitchingMiddleware)
    .use(frameLaunchSigningMiddleware)
    .use(typedDataValidationMiddleware) // Validate typed data before showing popup
    .use(blacklistCheckingMiddleware)
    .use(frameLaunchSigningMiddleware); // Recheck after asynchronous blacklist lookups.
  // Method handler middleware is added in requests.ts
}

// Export a singleton instance for debugging
let pipelineInstance: RequestPipeline | null = null;

export function getPipelineInstance(): RequestPipeline | null {
  return pipelineInstance;
}

export function setPipelineInstance(pipeline: RequestPipeline): void {
  pipelineInstance = pipeline;
}
