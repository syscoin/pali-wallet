import { SMART_ACCOUNT_CONTROLLER_PORT } from '../../source/shared/smartAccountControllerAuthority';
import { UTXO_FUNDING_PROGRESS } from '../../source/shared/utxoFundingProgress';

import type { Page } from '@playwright/test';

/** Observe terminal estimator replies on the synthetic wallet's real controller port. */
export async function observeNativeMaxQuotes(
  page: Page,
  { includePsbt = false } = {}
) {
  await page.evaluate(
    ({ portName, progressType, capturePsbt }) => {
      const quotes: Record<string, unknown>[] = [];
      (window as any).__nativeMaxQuotes = quotes;
      const connect = chrome.runtime.connect;
      chrome.runtime.connect = function (...args: any[]) {
        const port = Reflect.apply(connect, this, args) as chrome.runtime.Port;
        if (port.name !== portName) return port;

        let request: Record<string, unknown> | undefined;
        const post = port.postMessage;
        port.postMessage = function (message) {
          if (
            message?.type === 'CONTROLLER_ACTION' &&
            message.data?.methods?.join('.') ===
              'wallet.getEstimateSysTransactionFee'
          )
            request = message.data.params[0];
          return Reflect.apply(post, this, [message]);
        };
        port.onMessage.addListener((response) => {
          if (!request || response?.type === progressType) return;
          quotes.push({
            amount: request.amount,
            nativeSweep: request.nativeSweep,
            isMax: request.isMax,
            token: request.token,
            fee: response?.fee,
            grossAmount: response?.grossAmount,
            recipientAmount: response?.recipientAmount,
            hasPsbt: Boolean(response?.psbt),
            errorCode: response?.error?.code || response?.code,
            ...(capturePsbt ? { psbt: response?.psbt } : {}),
          });
          request = undefined;
        });
        return port;
      } as typeof chrome.runtime.connect;
    },
    {
      portName: SMART_ACCOUNT_CONTROLLER_PORT,
      progressType: UTXO_FUNDING_PROGRESS,
      capturePsbt: includePsbt,
    }
  );
}
