import { ethErrors } from 'helpers/errors';

import { isDappEncryptionMethod } from '../../../../shared/dappEncryptionRequest';
import { isDappMessageMethod } from '../../../../shared/dappMessageRequest';
import { ICustomEvent } from '../../../../types/index'; // need to use this relative import [avoid terminal error]
import {
  transactionApprovalExpired,
  watchApprovalSubmission,
  type DappSmartAccountMethod,
  type DappUtxoReview,
  type TransactionApprovalDocument,
} from '../../handlers/approvalSubmission';
import {
  bindDappAccountApproval,
  captureDappAccountApproval,
  dappSigningApprovalExpired,
} from '../../handlers/messageSignApproval';
import { getController } from 'scripts/Background';
import { KeyringAccountType } from 'types/network';
import {
  APPROVAL_CLIENT_READY,
  APPROVAL_EVENT,
  FIREFOX_EVENT_PAGE,
  APPROVAL_REGISTER,
  EVM_APPROVAL_DECLINED,
  UTXO_APPROVAL_FAILED,
} from 'utils/approvalClient';
import cleanErrorStack from 'utils/cleanErrorStack';
import type { IEvmTransactionContext } from 'utils/evmTransactionContext';

import {
  assertRequestActive,
  isRequestDocumentLive,
  probeDocumentLiveness,
  requestCancelledError,
} from './request-lifetime';
import { MethodRoute } from './types';
import type { DappEncryptionSdk } from '../../../../wallet/dappEncryptionApproval';

const readApprovalUrl = (url: string, approvalId: string): URL | undefined => {
  try {
    const parsed = new URL(url);
    const expected = new URL(chrome.runtime.getURL('external.html'));
    if (
      parsed.protocol === expected.protocol &&
      parsed.host === expected.host &&
      JSON.parse(parsed.searchParams.get('data') || '{}').approvalId ===
        approvalId
    )
      return parsed;
  } catch {
    // Missing/malformed browser-supplied URLs cannot identify an approval.
  }
  return undefined;
};

const isApprovalRoute = (url: URL, route: MethodRoute) =>
  url.pathname === '/external.html' ||
  url.pathname === `/external/${route}` ||
  (url.pathname === '/' && url.searchParams.get('externalRoute') === route);

const isApprovalClientLive = (
  clientId: string,
  approvalId: string,
  route: MethodRoute
) =>
  probeDocumentLiveness(async () => {
    if (FIREFOX_EVENT_PAGE) {
      const contexts = await chrome.runtime.getContexts({
        documentIds: [clientId],
      });
      return contexts.some((context) => {
        if (context.documentId !== clientId || context.frameId !== 0)
          return false;
        const url = readApprovalUrl(context.documentUrl || '', approvalId);
        return Boolean(url && isApprovalRoute(url, route));
      });
    }
    const { clients } = self as unknown as {
      clients: { get: (id: string) => Promise<{ url: string } | undefined> };
    };
    const client = await clients.get(clientId);
    const url = client && readApprovalUrl(client.url, approvalId);
    return Boolean(url && isApprovalRoute(url, route));
  });

const approvalReply = (event: any) => {
  if (FIREFOX_EVENT_PAGE) return event.reply;
  const port = event.ports?.[0];
  if (!port) return undefined;
  return (data: unknown) => {
    port.postMessage(data);
    port.close();
  };
};

const handleResponseEvent = async (
  event: ICustomEvent,
  eventName: string,
  host: string,
  approvalId: string,
  approvalClientId: string | null,
  route: MethodRoute,
  resolve: (value: unknown) => void,
  sender?: chrome.runtime.MessageSender,
  onStale?: () => void,
  onResponseStart?: () => void
): Promise<void> => {
  const expectedEventName = `${eventName}.${host}`;
  // Client.id identifies the created document even after BrowserRouter changes
  // Client.url. A reload/new view cannot inherit its approval capability.
  const source = (event as any).source;
  const sourceUrl = readApprovalUrl(source?.url, approvalId);
  if (!approvalClientId || source?.id !== approvalClientId || !sourceUrl)
    return;
  if (!isApprovalRoute(sourceUrl, route)) return;
  if (event.data?.eventName !== expectedEventName) {
    return;
  }
  onResponseStart?.();

  if (!(await isRequestDocumentLive(sender))) {
    onStale?.();
    return;
  }

  // Always resolve with the actual data sent by the component
  if (event.data.detail) {
    try {
      const parsedDetail = JSON.parse(event.data.detail);
      resolve(parsedDetail);
    } catch (error) {
      console.error('Error parsing event detail:', error);
      onStale?.(); // Malformed approval data must never count as acceptance.
    }
  } else {
    // Component sent a message but with no detail - resolve with null
    resolve(null);
  }
};

interface IPopupRequest {
  data?: object;
  eventName: string;
  frame?: ReturnType<
    typeof import('../../handlers/nevmFrameApproval').captureFrameApproval
  >;
  host: string;
  route: MethodRoute;
  sender?: chrome.runtime.MessageSender;
  signal?: AbortSignal;
}

/** Opens an approval popup for the original request document. */
export const popupPromise = async (request: IPopupRequest) => {
  if (
    !isDappMessageMethod(request.eventName) &&
    !isDappEncryptionMethod(request.eventName)
  )
    return openApprovalPopup(request);
  const { wallet } = getController();
  const approval = captureDappAccountApproval({
    host: request.host,
    method: request.eventName,
    params: Array.isArray(request.data) ? request.data : undefined,
    sender: request.sender,
    signal: request.signal,
    getWalletSessionGeneration: () => wallet.getWalletSessionGeneration(),
  });
  try {
    approval.assertCurrent();
    const encryptionSdk = approval.encryptionRequest
      ? wallet.ethereumTransaction
      : undefined;
    if (encryptionSdk)
      approval.bindSigner(
        'encryption-sdk',
        () =>
          getController().wallet === wallet &&
          wallet.ethereumTransaction === encryptionSdk
      );
    return await openApprovalPopup(
      { ...request, signal: approval.signal },
      approval,
      encryptionSdk
    );
  } finally {
    approval.dispose();
  }
};

const openApprovalPopup = async (
  { data, eventName, host, route, signal, sender, frame }: IPopupRequest,
  messageSignApproval?: ReturnType<typeof captureDappAccountApproval>,
  encryptionSdk?: DappEncryptionSdk
) => {
  assertRequestActive(signal);
  if (!(await isRequestDocumentLive(sender))) throw requestCancelledError();
  messageSignApproval?.assertCurrent();
  const { createPopup } = getController();
  const approvalId = crypto.randomUUID();

  // URLSearchParams in createPopup escapes the payload without changing it.
  data = data || {};
  const { psbt, assets, sentryFeeAuthorization, approvedContext } =
    data as Partial<DappUtxoReview['psbt']> & {
      approvedContext?: DappUtxoReview['context'];
    };
  const utxoMethod =
    route === MethodRoute.SignTx
      ? 'signSendAndSaveTransaction'
      : route === MethodRoute.SignPsbt
      ? 'signSyscoinPsbt'
      : undefined;
  const utxoReview:
    | Omit<DappUtxoReview, 'assertCurrent' | 'checkDocument' | 'getSignal'>
    | undefined =
    utxoMethod &&
    approvedContext &&
    typeof psbt === 'string' &&
    typeof assets === 'string'
      ? {
          method: utxoMethod,
          context: approvedContext,
          psbt: { psbt, assets, sentryFeeAuthorization },
        }
      : undefined;
  const evmContext =
    route === MethodRoute.SendEthTx || route === MethodRoute.SendCalls
      ? (data as { approvedContext?: IEvmTransactionContext }).approvedContext
      : undefined;
  const { bundleId, reservationId } = data as {
    bundleId?: string;
    reservationId?: string;
  };
  const evmBatch =
    route === MethodRoute.SendCalls &&
    typeof bundleId === 'string' &&
    typeof reservationId === 'string'
      ? {
          host,
          id: bundleId,
          reservationId,
          callCount: (data as { calls: readonly unknown[] }).calls.length,
        }
      : undefined;
  const executionMethods: readonly DappSmartAccountMethod[] = [
    'approveSmartAccountExecutionFeeQuote',
    'signSmartAccountPreparedOwner',
    'signSmartAccountCompositeOwner',
    'verifySmartAccountCompositePossession',
    'submitSmartAccountExecution',
  ];
  const smartMethods: readonly DappSmartAccountMethod[] | undefined =
    route === MethodRoute.SendEthTx || route === MethodRoute.SendCalls
      ? executionMethods
      : undefined;
  const tracksTransactionDocument = Boolean(
    evmContext || utxoReview || smartMethods || frame
  );

  const wallet = getController().wallet;
  if (messageSignApproval?.encryptionRequest && !encryptionSdk)
    throw dappSigningApprovalExpired();
  let deliverEncryption:
    | ((
        value: string,
        assertCurrent: () => void,
        onDispatch: () => void
      ) => Promise<void>)
    | undefined;
  let popup = null;
  let approvalClientId: string | null = null;
  let approvalDocumentId: string | null = null;
  let approvalTabId: number | undefined;
  let frameDocument: TransactionApprovalDocument | undefined;
  let submissionStarted = false;
  let stopWatchingSubmission: (() => void) | undefined;
  let unbindApprovalDocument: (() => void) | undefined;
  let transactionDocumentLifetime = new AbortController();
  let transactionDocumentRetired = false;
  let documentCheck = 0;
  let navigationPending = false;
  let onAbort: (() => void) | null = null;
  let challenge: string | null = null;
  let responseHandler: ((event: any) => void) | null = null;
  const registrations: Array<{
    reply: (response: any) => void;
    sender: chrome.runtime.MessageSender;
  }> = [];
  const register = (
    registrationSender: chrome.runtime.MessageSender,
    reply: (response: any) => void
  ) => {
    if (
      registrationSender.tab?.windowId !== popup?.id ||
      ((messageSignApproval || tracksTransactionDocument) &&
        registrationSender.tab?.id === undefined) ||
      (approvalDocumentId &&
        registrationSender.documentId !== approvalDocumentId)
    ) {
      reply({ status: 'unavailable', approvalId });
      return;
    }
    approvalDocumentId = registrationSender.documentId!;
    approvalTabId = registrationSender.tab?.id;
    challenge ||= crypto.randomUUID();
    reply({ status: 'registered', approvalId, challenge });
  };
  const registrationHandler = (
    message: any,
    registrationSender: chrome.runtime.MessageSender,
    reply: (response: any) => void
  ) => {
    if (FIREFOX_EVENT_PAGE && message?.type === APPROVAL_EVENT) {
      // An event page has no ServiceWorker Client. Firefox attests the same
      // popup document on registration, ready and each response.
      const url = readApprovalUrl(registrationSender.url || '', approvalId);
      if (
        !approvalDocumentId ||
        !url ||
        !isApprovalRoute(url, route) ||
        registrationSender.id !== chrome.runtime.id ||
        registrationSender.frameId !== 0 ||
        registrationSender.documentId !== approvalDocumentId ||
        approvalTabId === undefined ||
        registrationSender.tab?.id !== approvalTabId ||
        registrationSender.tab.windowId !== popup?.id
      )
        return false;
      messageHandler({
        data: message,
        source: { id: approvalDocumentId, url: url.href },
        reply,
      });
      // Ready is synchronous. Decline and Frame reviews wait for a reply.
      return message.waitForReply === true;
    }
    if (
      message?.type !== APPROVAL_REGISTER ||
      message.approvalId !== approvalId
    )
      return false;
    const url = readApprovalUrl(registrationSender.url || '', approvalId);
    if (
      registrationSender.id !== chrome.runtime.id ||
      registrationSender.frameId !== 0 ||
      !registrationSender.documentId ||
      url?.pathname !== '/external.html'
    ) {
      reply({ status: 'unavailable', approvalId });
      return false;
    }
    if (popup) register(registrationSender, reply);
    else if (registrations.length < 4)
      registrations.push({ sender: registrationSender, reply });
    else reply({ status: 'unavailable', approvalId });
    return true;
  };
  let onClientBound: (() => void) | null = null;
  const messageHandler = (event: any) => {
    if (event.data?.eventName === APPROVAL_CLIENT_READY) {
      const source = event.source;
      const url = readApprovalUrl(source?.url, approvalId);
      const respond = approvalReply(event);
      if (
        !challenge ||
        event.data?.challenge !== challenge ||
        event.data?.approvalId !== approvalId ||
        url?.pathname !== '/external.html' ||
        typeof source?.id !== 'string' ||
        !source.id ||
        !respond
      )
        return;
      const available =
        (!approvalClientId || approvalClientId === source.id) &&
        (!tracksTransactionDocument ||
          (!transactionDocumentRetired && !signal?.aborted)) &&
        (!messageSignApproval || messageSignApproval.isCurrent());
      if (available) {
        approvalClientId = source.id;
        const clientId = source.id;
        const approverIsLive = () =>
          isApprovalClientLive(clientId, approvalId, route);
        if (
          (messageSignApproval || tracksTransactionDocument) &&
          approvalDocumentId &&
          !unbindApprovalDocument
        ) {
          const unbind =
            messageSignApproval &&
            bindDappAccountApproval(
              approvalDocumentId,
              messageSignApproval,
              approverIsLive,
              {
                sdk: encryptionSdk!,
                assertCurrent: () => {
                  messageSignApproval.assertCurrent();
                  if (
                    encryptionSdk &&
                    wallet.ethereumTransaction !== encryptionSdk
                  )
                    throw dappSigningApprovalExpired();
                },
                deliver: (value, assertCurrent, onDispatch) => {
                  if (!deliverEncryption) throw dappSigningApprovalExpired();
                  return deliverEncryption(value, assertCurrent, onDispatch);
                },
              }
            );
          const retire = () => {
            if (tracksTransactionDocument) {
              transactionDocumentRetired = true;
              transactionDocumentLifetime.abort();
              onAbort?.();
            }
            messageSignApproval?.retire();
          };
          const checkNavigation = (complete: boolean) => {
            const check = ++documentCheck;
            void approverIsLive().then((live) => {
              if (check !== documentCheck || transactionDocumentRetired) return;
              if (!live) retire();
              else if (complete && !signal?.aborted) {
                transactionDocumentLifetime = new AbortController();
                navigationPending = false;
              }
            });
          };
          const onNavigation = (
            tabId: number,
            change: chrome.tabs.TabChangeInfo
          ) => {
            if (tabId !== approvalTabId) return;
            if (change.url) {
              const destination = readApprovalUrl(change.url, approvalId);
              if (!destination || !isApprovalRoute(destination, route)) {
                retire();
                return;
              }
            }
            if (
              change.status === 'loading' &&
              (!change.url || tracksTransactionDocument)
            ) {
              // Chrome can report loading during a same-document transition.
              // Resolve the originally enrolled client before treating it as a reload.
              navigationPending = tracksTransactionDocument;
              // Retire the current attempt immediately. If the same document
              // survives, only a fresh attempt after loading can proceed.
              transactionDocumentLifetime.abort();
              checkNavigation(false);
            } else if (change.status === 'complete' && navigationPending) {
              checkNavigation(true);
            }
          };
          unbindApprovalDocument = () => {
            chrome.tabs.onUpdated.removeListener(onNavigation);
            unbind?.();
          };
          chrome.tabs.onUpdated.addListener(onNavigation);
        }
        if (
          (route === MethodRoute.SendEthTx ||
            route === MethodRoute.SendCalls ||
            route === MethodRoute.SignTx ||
            frame ||
            utxoReview) &&
          approvalDocumentId &&
          !stopWatchingSubmission
        ) {
          const document: TransactionApprovalDocument = {
            getSignal: () => transactionDocumentLifetime.signal,
            isNavigationPending: () =>
              navigationPending &&
              !transactionDocumentRetired &&
              !signal?.aborted,
            assertCurrent: () => {
              if (
                signal?.aborted ||
                transactionDocumentRetired ||
                navigationPending
              )
                throw transactionApprovalExpired();
            },
            async checkDocument() {
              const [requestIsLive, approvalIsLive] = await Promise.all([
                isRequestDocumentLive(sender),
                approverIsLive(),
              ]);
              if (!requestIsLive || !approvalIsLive)
                throw transactionApprovalExpired();
            },
          };
          if (frame) frameDocument = document;
          else
            stopWatchingSubmission = watchApprovalSubmission(
              approvalDocumentId,
              (possible) => {
                submissionStarted = possible;
              },
              evmContext
                ? {
                    ...document,
                    context: evmContext,
                    batch: evmBatch,
                    ...(route === MethodRoute.SendEthTx
                      ? {
                          originalNonce: (data as { tx?: { nonce?: unknown } })
                            .tx?.nonce,
                        }
                      : {}),
                  }
                : undefined,
              utxoReview ? { ...document, ...utxoReview } : undefined,
              smartMethods
                ? {
                    ...document,
                    methods: smartMethods,
                    ...(evmContext?.account?.type ===
                    KeyringAccountType.SmartAccount
                      ? { allowInlinePayerBudget: true }
                      : {}),
                  }
                : undefined
            );
        }
        onClientBound?.();
      }
      respond({
        eventName: APPROVAL_CLIENT_READY,
        approvalId,
        status: available ? 'ready' : 'unavailable',
      });
      return;
    }
    responseHandler?.(event);
  };

  // The initial document may execute before windows.create invokes its
  // callback. Register first, then verify its browser-supplied popup identity.
  if (!FIREFOX_EVENT_PAGE) self.addEventListener('message', messageHandler);
  chrome.runtime.onMessage.addListener(registrationHandler);

  try {
    popup = await createPopup(route, { ...data, host, eventName, approvalId });
  } catch (error) {
    self.removeEventListener('message', messageHandler);
    chrome.runtime.onMessage.removeListener(registrationHandler);
    registrations
      .splice(0)
      .forEach(({ reply }) => reply({ status: 'unavailable', approvalId }));
    // Clear the flag if popup creation failed
    chrome.storage.local.remove(
      ['pali-popup-open', 'pali-popup-timestamp'],
      () => {
        if (chrome.runtime.lastError) {
          console.error(
            '[popup-promise] Failed to remove flags on error:',
            chrome.runtime.lastError
          );
        }
      }
    );
    throw error;
  }

  return new Promise((resolve, reject) => {
    let windowRemovalHandler: any = null;
    let resolved = false;
    let livenessInterval: ReturnType<typeof setInterval> | null = null;
    let checkingLiveness = false;
    let bindingDeadline: ReturnType<typeof setTimeout> | null = null;
    let processingResponse = false;

    // Clean up function to remove listeners
    const cleanup = () => {
      transactionDocumentRetired = true;
      transactionDocumentLifetime.abort();
      unbindApprovalDocument?.();
      stopWatchingSubmission?.();
      stopWatchingSubmission = undefined;
      if (livenessInterval) clearInterval(livenessInterval);
      if (bindingDeadline) clearTimeout(bindingDeadline);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      self.removeEventListener('message', messageHandler);
      chrome.runtime.onMessage.removeListener(registrationHandler);
      responseHandler = null;
      onClientBound = null;
      registrations
        .splice(0)
        .forEach(({ reply }) => reply({ status: 'unavailable', approvalId }));
      if (windowRemovalHandler) {
        chrome.windows.onRemoved.removeListener(windowRemovalHandler);
        windowRemovalHandler = null;
      }
    };

    const settle = (result: unknown, error?: Error) => {
      if (
        resolved ||
        signal?.aborted ||
        (messageSignApproval && !messageSignApproval.isCurrent())
      ) {
        return;
      }
      resolved = true;
      cleanup();
      // Clear the storage flag when popup resolves (either success or cancelled)
      chrome.storage.local.remove(
        ['pali-popup-open', 'pali-popup-timestamp'],
        () => {
          if (chrome.runtime.lastError) {
            console.error(
              '[popup-promise] Failed to remove flags on resolve:',
              chrome.runtime.lastError
            );
          }
        }
      );
      if (error) reject(error);
      else resolve(result);
    };
    deliverEncryption = async (value, assertCurrent, onDispatch) => {
      if (resolved || processingResponse) throw dappSigningApprovalExpired();
      assertCurrent();
      onDispatch();
      processingResponse = true;
      settle(value);
      if (!resolved) throw dappSigningApprovalExpired();
    };
    const cancellationError = () =>
      submissionStarted
        ? cleanErrorStack(
            ethErrors.rpc.internal(
              'Transaction submission outcome is unknown. Check the wallet activity and chain before submitting again.'
            )
          )
        : cleanErrorStack(
            ethErrors.provider.userRejectedRequest('User closed popup window')
          );

    // Message handler
    responseHandler = (swEvent: any) => {
      if (
        messageSignApproval?.encryptionRequest ||
        resolved ||
        processingResponse
      )
        return;
      // Only the bound popup can unlock and confirm. Neither a popup result
      // nor page-supplied fields can substitute a hash for the worker's send.
      if (route === MethodRoute.NevmFrame) {
        const source = swEvent.source;
        const url = readApprovalUrl(source?.url, approvalId);
        const respond = approvalReply(swEvent);
        if (
          !frame ||
          !frameDocument ||
          !approvalClientId ||
          !respond ||
          source?.id !== approvalClientId ||
          !url ||
          !isApprovalRoute(url, route) ||
          swEvent.data?.eventName !== eventName + '.' + host ||
          swEvent.data?.approvalId !== approvalId
        )
          return;
        void frame
          .command(swEvent.data.command, frameDocument, () => {
            submissionStarted = true;
          })
          .then((result) => {
            if (resolved) return;
            if ('view' in result) respond({ view: result.view });
            else {
              settle(result.value);
              respond({ approved: true });
            }
          })
          .catch((error) => {
            if (resolved) return;
            const duplicate =
              eventName === 'wallet_sendCalls' && error?.code === 5720;
            settle(
              undefined,
              submissionStarted
                ? cancellationError()
                : duplicate
                ? cleanErrorStack(
                    ethErrors.rpc.custom({
                      code: 5720,
                      message:
                        'There is already a bundle submitted with this id (Duplicate ID).',
                    })
                  )
                : cleanErrorStack(
                    ethErrors.rpc.internal(
                      'Frame review failed. Reopen the request.'
                    )
                  )
            );
            respond({ failed: true, uncertain: submissionStarted });
          });
        return;
      }
      handleResponseEvent(
        swEvent,
        eventName,
        host,
        approvalId,
        approvalClientId,
        route,
        (result) => {
          const failure = result as {
            code?: unknown;
            message?: unknown;
            type?: unknown;
          } | null;
          if (
            route === MethodRoute.SendEthTx &&
            failure?.type === EVM_APPROVAL_DECLINED
          ) {
            settle(
              undefined,
              submissionStarted
                ? cancellationError()
                : cleanErrorStack(ethErrors.provider.userRejectedRequest())
            );
            approvalReply(swEvent)?.(EVM_APPROVAL_DECLINED);
            return;
          }
          if (
            (route === MethodRoute.SignTx || route === MethodRoute.SignPsbt) &&
            failure?.type === UTXO_APPROVAL_FAILED
          ) {
            const { code, message } = failure;
            if (
              typeof message !== 'string' ||
              !message ||
              (code !== -32603 && code !== 4001)
            ) {
              onAbort?.();
              return;
            }
            settle(
              undefined,
              submissionStarted
                ? cancellationError()
                : cleanErrorStack(
                    code === 4001
                      ? ethErrors.provider.userRejectedRequest(message)
                      : ethErrors.rpc.internal(message)
                  )
            );
            return;
          }
          settle(result);
        },
        sender,
        () => onAbort?.(),
        () => {
          processingResponse = true;
        }
      );
    };

    // Window removal handler
    windowRemovalHandler = (windowId: number) => {
      if (windowId !== popup.id || resolved || processingResponse) {
        return;
      }

      // Clear the storage flag when popup closes
      chrome.storage.local.remove(
        ['pali-popup-open', 'pali-popup-timestamp'],
        () => {
          if (chrome.runtime.lastError) {
            console.error(
              '[popup-promise] Failed to remove flags on window close:',
              chrome.runtime.lastError
            );
          }
        }
      );

      // Reject with user rejection error instead of resolving with null
      // This allows null to be used as a valid success response
      cleanup();
      resolved = true; // Mark as resolved to prevent double resolution
      reject(cancellationError());
    };

    onAbort = () => {
      if (resolved) return;
      resolved = true;
      cleanup();
      chrome.storage.local.remove(['pali-popup-open', 'pali-popup-timestamp']);
      // Closing an approval rejects it; cancellation never authorizes a request.
      chrome.windows.remove(popup.id, () => {
        void chrome.runtime.lastError;
      });
      reject(
        submissionStarted
          ? cancellationError()
          : messageSignApproval
          ? dappSigningApprovalExpired()
          : requestCancelledError()
      );
    };

    // Add listeners
    chrome.windows.onRemoved.addListener(windowRemovalHandler);
    // Soft UI feedback appears at 1.8 seconds; abandoned/unbound documents get
    // a separate hard deadline so flags and the popup cannot strand the queue.
    bindingDeadline = setTimeout(() => onAbort?.(), 10000);
    onClientBound = () => {
      if (bindingDeadline) clearTimeout(bindingDeadline);
      bindingDeadline = null;
    };
    registrations
      .splice(0)
      .forEach(({ sender: registrationSender, reply }) =>
        register(registrationSender, reply)
      );
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (sender?.documentId && !resolved) {
      livenessInterval = setInterval(async () => {
        if (checkingLiveness || resolved) return;
        checkingLiveness = true;
        try {
          if (!(await isRequestDocumentLive(sender))) onAbort?.();
        } finally {
          checkingLiveness = false;
        }
      }, 1000);
    }
  });
};
