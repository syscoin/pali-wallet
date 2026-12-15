import type { TFunction } from 'i18next';

export const TRANSACTION_APPROVAL_EXPIRED = 'TRANSACTION_APPROVAL_EXPIRED';
export const TRANSACTION_APPROVAL_LOADING = 'TRANSACTION_APPROVAL_LOADING';

declare const TARGET_BROWSER: string | undefined;
export const FIREFOX_EVENT_PAGE =
  typeof TARGET_BROWSER !== 'undefined' && TARGET_BROWSER === 'firefox';
export const APPROVAL_EVENT = 'PALI_APPROVAL_EVENT';
export const APPROVAL_REGISTER = 'PALI_APPROVAL_REGISTER';
export const EVM_APPROVAL_DECLINED = 'evm-approval-declined';
export const UTXO_APPROVAL_FAILED = 'utxo-approval-failed';
export const APPROVAL_CLIENT_READY = 'pali-approval-client-ready';
export const APPROVAL_HANDSHAKE_TIMEOUT_MS = 1800;

/** Wait for the bound worker before closing the popup so window removal cannot race the decline. */
export async function declineEvmApproval(eventName: string): Promise<void> {
  if (FIREFOX_EVENT_PAGE) {
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, APPROVAL_HANDSHAKE_TIMEOUT_MS);
      chrome.runtime.sendMessage(
        {
          type: APPROVAL_EVENT,
          eventName,
          waitForReply: true,
          detail: JSON.stringify({ type: EVM_APPROVAL_DECLINED }),
        },
        () => {
          void chrome.runtime.lastError;
          clearTimeout(timeout);
          resolve();
        }
      );
    });
    return;
  }
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return;
  const channel = new MessageChannel();
  try {
    await new Promise<void>((resolve) => {
      const deadline = setTimeout(resolve, APPROVAL_HANDSHAKE_TIMEOUT_MS);
      channel.port1.onmessage = () => {
        clearTimeout(deadline);
        resolve();
      };
      try {
        worker.postMessage(
          {
            eventName,
            detail: JSON.stringify({ type: EVM_APPROVAL_DECLINED }),
          },
          [channel.port2]
        );
      } catch {
        clearTimeout(deadline);
        resolve();
      }
    });
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
}

const approvalGuidance: Record<string, string> = {
  'This approval has expired. Close this window and request it again.':
    'app.approvalExpired',
  'Could not read this approval. Close this window and request it again.':
    'app.approvalReadFailed',
  'Approval connection cancelled.': 'app.approvalCancelled',
  'Approval connection timed out. Retry or close this window and request it again.':
    'app.approvalTimedOut',
  'This approval is no longer available. Close this window and request it again.':
    'app.approvalUnavailable',
  'Could not connect this approval. Retry or close this window.':
    'app.approvalConnectionFailed',
};

// Project only our own guidance at render time. Error identity, handshake
// state and any unknown diagnostic remain unchanged.
export const translateApprovalGuidance = (
  message: string,
  t: TFunction
): string =>
  Object.prototype.hasOwnProperty.call(approvalGuidance, message)
    ? t(approvalGuidance[message])
    : message;

/** Bind the initial approval document before BrowserRouter changes its URL. */
export const connectApprovalClient = (
  signal?: AbortSignal,
  timeoutMs = APPROVAL_HANDSHAKE_TIMEOUT_MS
): Promise<void> => {
  let approvalId: string | undefined;
  try {
    const url = new URL(window.location.href);
    approvalId = JSON.parse(url.searchParams.get('data') || '{}').approvalId;
    // Standalone external/hardware pages do not belong to a dapp approval.
    if (!approvalId) return Promise.resolve();
    if (typeof approvalId !== 'string' || url.pathname !== '/external.html') {
      return Promise.reject(
        new Error(
          'This approval has expired. Close this window and request it again.'
        )
      );
    }
  } catch {
    return Promise.reject(
      new Error(
        'Could not read this approval. Close this window and request it again.'
      )
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let channel: MessageChannel | undefined;
    const closeChannel = () => {
      channel?.port1.close();
      channel?.port2.close();
      channel = undefined;
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (retry) clearTimeout(retry);
      closeChannel();
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error('Approval connection cancelled.'));
    const deadline = setTimeout(
      () =>
        finish(
          new Error(
            'Approval connection timed out. Retry or close this window and request it again.'
          )
        ),
      timeoutMs
    );
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }

    try {
      // Chrome binds this registration to the popup's tab/window/document.
      // The challenge bridges that identity to ServiceWorker Client.id, which
      // remains stable across same-document routing but changes on reload.
      chrome.runtime.sendMessage(
        { type: APPROVAL_REGISTER, approvalId },
        (reply) => {
          if (settled) return;
          if (chrome.runtime.lastError || reply?.status === 'unavailable') {
            finish(
              new Error(
                'This approval is no longer available. Close this window and request it again.'
              )
            );
            return;
          }
          if (
            reply?.approvalId !== approvalId ||
            reply?.status !== 'registered' ||
            typeof reply?.challenge !== 'string' ||
            !reply.challenge
          )
            return;

          const ready = {
            eventName: APPROVAL_CLIENT_READY,
            approvalId,
            challenge: reply.challenge,
          };
          const onBound = (response: any) => {
            if (
              response?.eventName !== APPROVAL_CLIENT_READY ||
              response.approvalId !== approvalId
            )
              return;
            if (response.status === 'ready') finish();
            else if (response.status === 'unavailable') {
              finish(
                new Error(
                  'This approval has expired. Close this window and request it again.'
                )
              );
            }
          };
          if (FIREFOX_EVENT_PAGE) {
            chrome.runtime.sendMessage(
              { type: APPROVAL_EVENT, ...ready },
              (response) => {
                if (chrome.runtime.lastError) {
                  finish(
                    new Error(
                      'Could not connect this approval. Retry or close this window.'
                    )
                  );
                } else onBound(response);
              }
            );
            return;
          }
          const bind = () => {
            if (settled) return;
            closeChannel();
            const worker = navigator.serviceWorker?.controller;
            if (worker) {
              try {
                channel = new MessageChannel();
                channel.port1.onmessage = (event) => onBound(event.data);
                channel.port1.start();
                worker.postMessage(ready, [channel.port2]);
                return;
              } catch {
                closeChannel();
              }
            }
            if (!settled) retry = setTimeout(bind, 100);
          };
          bind();
        }
      );
    } catch {
      finish(
        new Error(
          'Could not connect this approval. Retry or close this window.'
        )
      );
    }
  });
};
