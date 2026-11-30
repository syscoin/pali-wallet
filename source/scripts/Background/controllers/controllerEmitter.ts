import {
  SMART_ACCOUNT_CONTROLLER_PORT,
  SMART_ACCOUNT_FEE_APPROVAL,
  SMART_ACCOUNT_FEE_REVIEW,
  isOwnedSmartAccountControllerCall,
  type SmartAccountControllerCallOptions,
  type SmartAccountControllerFeeReview,
} from '../../../shared/smartAccountControllerAuthority';
import {
  MIN_FUNDING_PROGRESS_PARENTS,
  isOwnedUtxoQuoteCall,
  isUtxoFundingProgressMessage,
  type UtxoFundingProgress,
} from '../../../shared/utxoFundingProgress';
import { assertJsonWorkBudget } from '../../../utils/requestPayloadBudget';

import type { IMasterController } from '.';
import { isOwnedUtxoReplacementCall } from './utxoReplacementReview';

type ControllerCallOptions = Partial<SmartAccountControllerCallOptions> & {
  onFundingProgress?: (progress: UtxoFundingProgress) => void;
  signal?: AbortSignal;
};

type Methods<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => any
    ? [K]
    : T[K] extends object
    ? [K, ...Methods<T[K]>]
    : never;
}[keyof T];

// Check if the runtime is available and not invalidated
const isRuntimeAvailable = (): boolean => {
  try {
    return !!chrome?.runtime?.id;
  } catch {
    return false;
  }
};

function controllerResponseError(response: any): unknown {
  if (
    !response ||
    !(
      response.error ||
      (response.success === false &&
        Object.prototype.hasOwnProperty.call(response, 'error'))
    )
  )
    return undefined;
  if (response.error === true && response.code) return response;
  if (response.error && typeof response.error === 'object')
    return response.error;
  return new Error(
    typeof response.error === 'string' && response.error.trim()
      ? response.error
      : typeof response.message === 'string' && response.message.trim()
      ? response.message
      : 'Wallet operation failed'
  );
}

/** A Port is owned by the actual browser document, not a React component. No signing retry. */
function ownedControllerCall(
  methods: readonly string[],
  params: any[],
  timeout: number,
  options?: ControllerCallOptions
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let port: chrome.runtime.Port | undefined,
      settled = false;
    const quote = isOwnedUtxoQuoteCall(methods);
    const quoteSignal = quote ? options?.signal : undefined;
    const cancelled = () =>
      finish(new DOMException('Funding review cancelled', 'AbortError'));
    const lifetime = new AbortController();
    let feePending: object | undefined;
    const feeIds = new Set<string>();
    const finish = (error: unknown, response?: unknown) => {
      if (settled) return;
      settled = true;
      quoteSignal?.removeEventListener('abort', cancelled);
      lifetime.abort();
      clearTimeout(timer);
      port?.onDisconnect.removeListener(disconnected);
      port?.onMessage.removeListener(received);
      try {
        port?.disconnect();
      } catch {
        /* A retired browser document already owns no Port. */
      }
      if (error) reject(error);
      else resolve(response);
    };
    const disconnected = () =>
      finish(new Error('Wallet approval document disconnected'));
    const received = (response: unknown) => {
      if (quote && isUtxoFundingProgressMessage(response)) {
        clearTimeout(timer);
        timer = setTimeout(timedOut, timeout);
        if (response.total >= MIN_FUNDING_PROGRESS_PARENTS) {
          options?.onFundingProgress?.({
            completed: response.completed,
            total: response.total,
          });
        }
        return;
      }
      if (
        response &&
        typeof response === 'object' &&
        (response as { type?: unknown }).type === SMART_ACCOUNT_FEE_REVIEW
      ) {
        try {
          assertJsonWorkBudget(response);
          const review = (
            response as { review?: SmartAccountControllerFeeReview }
          ).review;
          if (
            !options?.confirmFee ||
            ![
              'submitSmartAccountExecution',
              'registerSmartAccountOnChain',
            ].includes(methods[1]) ||
            feePending ||
            feeIds.size >= 2 ||
            typeof review?.id !== 'string' ||
            !/^[A-Za-z0-9_-]{1,160}$/.test(review.id) ||
            feeIds.has(review.id) ||
            !Number.isFinite(review.validForMs) ||
            review.validForMs <= 0 ||
            review.validForMs > 90_000
          )
            throw new Error('Invalid Smart account fee review');
          feeIds.add(review.id);
          const attempt = {};
          feePending = attempt;
          void Promise.resolve()
            .then(() => options.confirmFee!(review, lifetime.signal))
            .then((id) => {
              if (settled || feePending !== attempt || lifetime.signal.aborted)
                return;
              if (id !== null && id !== review.id)
                throw new Error('Smart account fee approval changed');
              feePending = undefined;
              port!.postMessage({
                type: SMART_ACCOUNT_FEE_APPROVAL,
                id: review.id,
                approved: id === review.id,
              });
            })
            .catch((error) => finish(error));
        } catch (error) {
          finish(error);
        }
        return;
      }
      finish(controllerResponseError(response), response);
    };
    const timedOut = () => finish(new Error('Network request timed out'));
    let timer = setTimeout(timedOut, timeout);
    if (quoteSignal?.aborted) return cancelled();
    quoteSignal?.addEventListener('abort', cancelled, { once: true });
    try {
      if (!isRuntimeAvailable())
        throw new Error(
          'Extension context invalidated. Please reload the extension.'
        );
      port = chrome.runtime.connect({ name: SMART_ACCOUNT_CONTROLLER_PORT });
      port.onDisconnect.addListener(disconnected);
      port.onMessage.addListener(received);
      port.postMessage({
        type: 'CONTROLLER_ACTION',
        data: { methods, params },
      });
    } catch (error) {
      finish(error);
    }
  });
}

export async function controllerEmitter<
  T extends IMasterController,
  P extends
    | Methods<T>
    | ['wallet', 'authorizeDappManualNonce']
    | ['wallet', 'performDappEncryptionApproval']
>(
  methods: P,
  params?: any[],
  timeout = 10000,
  retryConnection = true,
  options?: ControllerCallOptions
) {
  if (
    isOwnedSmartAccountControllerCall(methods) ||
    isOwnedUtxoReplacementCall(methods) ||
    isOwnedUtxoQuoteCall(methods)
  )
    return ownedControllerCall(
      methods as readonly string[],
      params || [],
      timeout,
      options
    );
  // Add retry logic for service worker lifecycle issues
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 500; // Start with 500ms to reduce spam

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await new Promise((resolve, reject) => {
        // Check if runtime is available before attempting to send message
        if (!isRuntimeAvailable()) {
          return reject(
            new Error(
              'Extension context invalidated. Please reload the extension.'
            )
          );
        }

        // Use a timeout to detect unresponsive service workers
        const timeoutId = setTimeout(() => {
          reject(new Error('Network request timed out'));
        }, timeout);

        try {
          chrome.runtime.sendMessage(
            {
              type: 'CONTROLLER_ACTION',
              data: {
                methods,
                params: params || [],
              },
            },
            (response) => {
              clearTimeout(timeoutId);

              // Check for runtime errors
              if (chrome.runtime.lastError) {
                const error = chrome.runtime.lastError;
                console.error('Runtime error in controllerEmitter:', error);

                // Provide more specific error messages for common issues
                if (error.message?.includes('Receiving end does not exist')) {
                  return reject(
                    new Error(
                      'Could not establish connection. Receiving end does not exist.'
                    )
                  );
                } else if (
                  error.message?.includes('Extension context invalidated')
                ) {
                  return reject(
                    new Error(
                      'Extension context invalidated. Please reload the extension.'
                    )
                  );
                }

                return reject(error);
              }

              const failure = controllerResponseError(response);
              if (failure) return reject(failure);

              resolve(response);
            }
          );
        } catch (error) {
          clearTimeout(timeoutId);
          console.error('Error sending message in controllerEmitter:', error);
          reject(error);
        }
      });
    } catch (error: any) {
      // If this is a connection error and we have retries left, wait and retry
      // Don't retry on network timeouts - we already waited 10 seconds
      if (
        retryConnection &&
        attempt < MAX_RETRIES - 1 &&
        !error.message?.includes('Network request timed out') &&
        (error.message?.includes('Could not establish connection') ||
          error.message?.includes('Receiving end does not exist') ||
          error.message?.includes('Extension context invalidated'))
      ) {
        const delay = RETRY_DELAY * Math.pow(2, attempt); // Exponential backoff
        console.log(
          `[controllerEmitter] Retrying after ${delay}ms (attempt ${
            attempt + 1
          }/${MAX_RETRIES}) for method: ${methods.join('.')}`
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      // For non-connection errors or if we're out of retries, throw the error
      throw error;
    }
  }

  // If we get here, all retries failed
  throw new Error(
    'Failed to connect to service worker after multiple attempts'
  );
}

// Removed unused default export that was causing retry loops
// All communication should use the named export controllerEmitter with 'CONTROLLER_ACTION' type
