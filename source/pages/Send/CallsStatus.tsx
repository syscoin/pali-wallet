import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from 'components/index';
import { useQueryData } from 'hooks/index';
import { dispatchBackgroundEvent } from 'utils/browser';
import { ellipsis } from 'utils/format';
import {
  CALLS_STATUS_CONFIRMED,
  CALLS_STATUS_OFFCHAIN_FAILURE,
  CALLS_STATUS_PARTIALLY_REVERTED,
  CALLS_STATUS_PENDING,
  CALLS_STATUS_REVERTED,
} from 'utils/sendCallsBatch';

interface ICallsStatusReceipt {
  blockHash: string;
  blockNumber: string;
  gasUsed: string;
  logs: Array<{ address: string; data: string; topics: string[] }>;
  status: '0x0' | '0x1';
  transactionHash: string;
}

interface ICallsStatusData {
  callsStatus: {
    atomic: boolean;
    chainId: string;
    id: string;
    receipts?: ICallsStatusReceipt[];
    status: number;
    version: string;
  };
  eventName: string;
  frameBatch?: boolean;
  host: string;
}

// Read-only EIP-5792 wallet_showCallsStatus popup: displays the resolved
// bundle status. The RPC method itself returns nothing, so the request is
// resolved as soon as the popup has rendered; the user closes it manually.
export const CallsStatus: React.FC = () => {
  const { t } = useTranslation();
  const { callsStatus, eventName, host, frameBatch } =
    useQueryData() as ICallsStatusData;
  const resolvedRef = useRef(false);

  useEffect(() => {
    if (resolvedRef.current || !eventName || !host) {
      return;
    }
    resolvedRef.current = true;
    dispatchBackgroundEvent(`${eventName}.${host}`, null);
  }, [eventName, host]);

  // The background has checked the successful rotation and failed atomic
  // application group. Historical bundles have no such rotation guarantee.
  const revertedFrame =
    frameBatch === true &&
    callsStatus?.status === CALLS_STATUS_REVERTED &&
    callsStatus.receipts?.length === 1 &&
    callsStatus.receipts[0].status === '0x0';
  const statusLabel = (() => {
    if (
      frameBatch === true &&
      callsStatus?.status === CALLS_STATUS_OFFCHAIN_FAILURE
    )
      return t('transactions.replaced');
    switch (callsStatus?.status) {
      case CALLS_STATUS_PENDING:
        return t('send.pending');
      case CALLS_STATUS_CONFIRMED:
        return t('send.confirmed');
      case CALLS_STATUS_REVERTED:
        return t(
          revertedFrame ? 'send.frameApplicationReverted' : 'send.reverted'
        );
      case CALLS_STATUS_PARTIALLY_REVERTED:
        return t('send.partiallyReverted');
      default:
        return String(callsStatus?.status ?? '');
    }
  })();

  const statusColor =
    callsStatus?.status === CALLS_STATUS_CONFIRMED
      ? 'text-brand-green'
      : callsStatus?.status === CALLS_STATUS_PENDING
      ? 'text-brand-yellowAccent'
      : 'text-brand-red';

  const handleClose = () => {
    // This read-only popup owns no Send draft; another window may have one.
    window.close();
  };

  if (!callsStatus) {
    return null;
  }

  return (
    <div className="h-screen w-full min-w-0 flex flex-col">
      <div className="bg-brand-blue600 p-4 shrink-0">
        <h1 className="text-brand-white text-base font-medium">
          {t('send.batchStatus')}
        </h1>
        <p className="text-brand-gray200 text-xs mt-1 break-all">{host}</p>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        <div className="bg-bkg-3 rounded-lg p-4 space-y-2">
          <div className="flex justify-between gap-2 text-sm">
            <span className="shrink-0 text-brand-gray200">
              {t('send.status')}
            </span>
            <span
              className={`min-w-0 text-right break-words font-medium ${statusColor}`}
            >
              {statusLabel} ({callsStatus.status})
            </span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-brand-gray200">{t('send.chainId')}</span>
            <span className="text-brand-white">{callsStatus.chainId}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-brand-gray200">
              {t('send.batchTransaction')}
            </span>
            <span className="text-brand-white">
              {t(
                callsStatus.atomic ? 'send.atomicMode' : 'send.sequentialMode'
              )}
            </span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-brand-gray200">{t('send.batchId')}</span>
            <span className="text-brand-white" title={callsStatus.id}>
              {ellipsis(callsStatus.id, 10, 6)}
            </span>
          </div>
        </div>

        {revertedFrame && (
          <p
            role="status"
            className="rounded-lg bg-bkg-3 p-4 text-sm text-brand-yellowAccent"
          >
            {t('send.frameRotationPersisted')}
          </p>
        )}
        {(callsStatus.receipts || []).length > 0 && (
          <div className="space-y-2">
            <h2 className="text-brand-gray200 text-sm">{t('send.receipts')}</h2>
            {callsStatus.receipts.map((receipt) => (
              <div
                key={receipt.transactionHash}
                className="bg-bkg-3 rounded-lg p-3 space-y-1 text-xs"
              >
                <div className="flex justify-between">
                  <span className="text-brand-gray200">
                    {t('send.transaction')}
                  </span>
                  <span
                    className="text-brand-white"
                    title={receipt.transactionHash}
                  >
                    {ellipsis(receipt.transactionHash, 10, 6)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-brand-gray200">{t('send.status')}</span>
                  <span
                    className={
                      receipt.status === '0x1'
                        ? 'text-brand-green'
                        : 'text-brand-red'
                    }
                  >
                    {receipt.status === '0x1'
                      ? t('send.confirmed')
                      : t('send.reverted')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-brand-gray200">{t('send.block')}</span>
                  <span className="text-brand-white">
                    {parseInt(receipt.blockNumber, 16)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-brand-gray200">{t('send.gas')}</span>
                  <span className="text-brand-white">
                    {parseInt(receipt.gasUsed, 16)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-4 shrink-0">
        <Button
          variant="secondary"
          type="button"
          fullWidth
          onClick={handleClose}
        >
          {t('buttons.close')}
        </Button>
      </div>
    </div>
  );
};
