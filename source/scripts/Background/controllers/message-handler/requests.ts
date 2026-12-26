import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { ethErrors } from 'helpers/errors';

import { normalizeDappCallsRequest } from '../../../../shared/dappCalls.ts';
import {
  isDappSyscoinRead,
  normalizeDappSyscoinRead,
} from '../../../../shared/dappSyscoinReads.ts';
import { normalizeDappTransaction } from '../../../../shared/dappTransaction.ts';
import {
  isDappWalletControlMethod,
  normalizeDappWalletControl,
} from '../../../../shared/dappWalletControl.ts';
import {
  p2mrPaymentNetwork,
  p2mrPaymentParameters,
} from '../../../../shared/p2mrPaymentAddress';
import {
  p2mrAddressChain,
  publishedP2MRAccountResponse,
} from '../../../../shared/p2mrPublication';
import { getController } from 'scripts/Background';
import cleanErrorStack from 'utils/cleanErrorStack';
import {
  getPersonalSignParams,
  isValidPersonalSignMessage,
} from 'utils/personalSignReview';
import { assertProviderRequestBudget } from 'utils/requestPayloadBudget';

import {
  clearProviderCache as clearMethodHandlerCache,
  createDefaultMethodHandler,
} from './method-handlers';
import { getMethodConfig } from './method-registry';
import {
  createDefaultPipeline,
  Middleware,
  requestCoordinator,
  RequestExecutor,
  setPipelineInstance,
} from './request-pipeline';
import { IEnhancedRequestContext } from './types';

type RequestContext = Pick<
  IEnhancedRequestContext['originalRequest'],
  'sender' | 'signal'
>;

// Export clearProviderCache for backward compatibility
export const clearProviderCache = () => {
  clearMethodHandlerCache();
};

// Create the method handler instance
const defaultMethodHandler = createDefaultMethodHandler();

// Create the pipeline instance
const pipeline = createDefaultPipeline();

// Store pipeline instance for debugging
setPipelineInstance(pipeline);

// Add the method handler as the final middleware
const finalMethodHandlerMiddleware: Middleware = async (context) => {
  const result = await defaultMethodHandler.handle(context);
  return result;
};

// Add the method handler as the final middleware
pipeline.use(finalMethodHandlerMiddleware);

/**
 * Main method handler that coordinates the entire request pipeline
 * This includes:
 * 1. Hardware wallet compatibility check
 * 2. Authentication (prompts for login if needed)
 * 3. Connection (prompts for connection if needed)
 * 4. Method execution
 *
 * @param host - The requesting host/domain
 * @param data - The request data containing method and params
 * @return The method result
 */
export const methodRequest = async (
  host: string,
  data: { method: string; network?: string; params?: any[] },
  requestContext?: RequestContext
) => {
  assertProviderRequestBudget(data);
  // Never expose raw digest signing to connected sites. ECDSA smart accounts
  // can share an owner with a dapp-facing EOA, so an eth_sign signature over a
  // UserOperation hash could otherwise be replayed as account authorization.
  if (data.method === 'eth_sign') {
    throw cleanErrorStack(
      ethErrors.provider.unsupportedMethod('eth_sign is not supported.')
    );
  }

  // Get method configuration from registry
  const methodConfig = getMethodConfig(data.method);

  if (!methodConfig) {
    console.warn(`[Pipeline] Unknown method: ${data.method}`);
    throw cleanErrorStack(ethErrors.rpc.methodNotFound());
  }

  // Generic params normalization: if params exists but is not an array, wrap it in an array
  // This handles cases where dApps send params as objects directly instead of [object]
  if (
    data.params !== undefined &&
    data.params !== null &&
    !Array.isArray(data.params)
  ) {
    data.params = [data.params];
  }

  if (data.method === 'eth_sendTransaction') {
    if (!data.params || data.params.length !== 1)
      throw ethErrors.rpc.invalidParams('Expected one transaction');
    data.params = [normalizeDappTransaction(data.params[0])];
  }
  if (data.method === 'wallet_sendCalls') {
    if (!data.params || data.params.length !== 1)
      throw ethErrors.rpc.invalidParams('Expected one calls request');
    data.params = [normalizeDappCallsRequest(data.params[0])];
  }
  if (data.method === 'personal_sign') {
    const params = getPersonalSignParams(data.params);
    if (!params)
      throw ethErrors.rpc.invalidParams(
        'personal_sign requires a message and an account address'
      );
    if (!isValidPersonalSignMessage(params.message))
      throw ethErrors.rpc.invalidParams(
        'personal_sign hexadecimal messages must contain complete bytes'
      );
  }
  if (isDappWalletControlMethod(data.method))
    normalizeDappWalletControl(data.method, data.params);

  if (isDappSyscoinRead(data.method))
    data.params = [
      ...normalizeDappSyscoinRead(data.method, data.params).params,
    ];

  // Parse the method prefix and name
  const [prefix, methodName] = data.method.includes('_')
    ? data.method.split('_')
    : [undefined, data.method];

  // Build the enhanced request context
  const context: IEnhancedRequestContext = {
    originalRequest: {
      type: 'METHOD_REQUEST',
      method: data.method,
      params: data.params,
      host,
      sender: requestContext?.sender || {},
      signal: requestContext?.signal,
      network: data.network,
    },
    methodConfig,
    prefix,
    methodName,
  };

  try {
    // Execute the request through the pipeline
    const result = await pipeline.execute(context);
    const address = publishedP2MRAccountResponse(data.method, result);
    if (address) {
      const { dapp, wallet } = getController();
      const assertCurrent = dapp.captureApproval(host);
      const granted = dapp.getAccount(host);
      const canPublish = (account: typeof granted) => {
        if (
          !granted ||
          !account ||
          account.id !== granted.id ||
          account.address !== granted.address ||
          account.xpub !== granted.xpub ||
          account.paymentProfile !== granted.paymentProfile
        )
          return false;
        if (
          methodName !== 'getChangeAddress' ||
          account.paymentProfile !== 'p2mr-hd-v1'
        )
          return account.address === address;

        // Issuance already reserved a child. Check the granted wallet's
        // change branch without allocating a second address.
        const network = dapp.getNetwork();
        const chain = p2mrPaymentNetwork(network);
        if (
          !chain ||
          network.kind !== 'syscoin' ||
          p2mrAddressChain(account.address) !== network.chainId
        )
          return false;
        const { genesisHash, encoding } = p2mrPaymentParameters(chain);
        try {
          return [account.xpub, ...(account.paymentWatchPages ?? [])].some(
            (page) =>
              parsePaymentWindow(
                page,
                genesisHash,
                encoding.bech32Hrp
              ).change.some((child) => child.address === address)
          );
        } catch {
          return false;
        }
      };
      if (
        !canPublish(granted) ||
        !(await wallet.getP2MRPaymentActive(address)) ||
        requestContext?.signal?.aborted ||
        !canPublish(dapp.getAccount(host))
      ) {
        throw ethErrors.provider.unauthorized(
          'Payment address is unavailable on this network'
        );
      }
      assertCurrent();
    }
    return result;
  } catch (error) {
    // Ensure errors are properly cleaned
    if (error.code && error.message) {
      throw error; // Already formatted error
    }
    throw cleanErrorStack(error);
  }
};

// Initialize the request coordinator with methodRequest as the executor
// This avoids circular dependencies while allowing queued requests to be re-executed
requestCoordinator.setRequestExecutor(methodRequest as RequestExecutor);

/**
 * Enable/connect wallet - for backward compatibility
 */
export const enable = async (
  host: string,
  isSyscoinDapp = false,
  requestContext?: RequestContext
) => {
  // Route through the main method request handler
  const method = isSyscoinDapp ? 'sys_requestAccounts' : 'eth_requestAccounts';
  return methodRequest(host, { method }, requestContext);
};

/**
 * Check if wallet is unlocked - for backward compatibility
 */
export const isUnlocked = () => {
  const { wallet } = getController();
  return wallet.isUnlocked();
};
