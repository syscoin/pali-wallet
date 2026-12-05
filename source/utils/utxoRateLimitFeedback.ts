import type { TFunction } from 'i18next';
import type { ToastOptions } from 'react-toastify';

export function utxoRateLimitMessage(t: TFunction, txid?: string) {
  return utxoMessageWithTxid(t, t('transactions.replay.rateLimited'), txid);
}

export function utxoMessageWithTxid(
  t: TFunction,
  message: string,
  txid?: string
) {
  return typeof txid === 'string' && /^[a-f0-9]{64}$/.test(txid)
    ? `${message}\n${t('send.transactionId')}: ${txid}`
    : message;
}

// Leave the public ID readable and selectable after the confirmation closes.
export const utxoTxidToast: ToastOptions = {
  autoClose: 15000,
  closeButton: true,
  closeOnClick: false,
  pauseOnHover: true,
  style: {
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-line',
    userSelect: 'text',
  },
};
