import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { usesP2MRPaymentSigner } from '../../utils/syscoinPsbtReview';
import { Button, DeviceWaitingBanner, ErrorModal } from 'components/index';
import { LoadingComponent, PqSigningOverlay } from 'components/Loading';
import { PageActionFooter } from 'components/PageActionFooter';
import { SyscoinTransactionDetailsFromPSBT } from 'components/TransactionDetails';
import { useQueryData, useUtils } from 'hooks/index';
import { useController } from 'hooks/useController';
import { RootState } from 'state/store';
import { UTXO_APPROVAL_FAILED } from 'utils/approvalClient';
import { dispatchBackgroundEvent } from 'utils/browser';
import { SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS } from 'utils/constants';
import {
  handleTransactionError,
  isUserCancellationError,
} from 'utils/errorHandling';
import { sanitizeErrorMessage } from 'utils/syscoinErrorSanitizer';
import { utxoRateLimitMessage } from 'utils/utxoRateLimitFeedback';

interface ISign {
  signOnly?: boolean;
}

const Sign: React.FC<ISign> = ({ signOnly = false }) => {
  const { controllerEmitter } = useController();
  const queryData = useQueryData();
  const { host, eventName } = queryData;
  const data = React.useMemo(() => {
    const payload = { ...queryData };
    delete payload.host;
    delete payload.eventName;
    return payload;
  }, [queryData]);
  const { t } = useTranslation();
  const { alert } = useUtils();
  const [loading, setLoading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [submissionNotice, setSubmissionNotice] = useState<{
    rateLimited: boolean;
    txid?: string;
  }>();
  const submissionUnknown = Boolean(submissionNotice);
  const approvalActionRef = React.useRef<
    | 'ready'
    | 'submitting'
    | 'outcome-unknown'
    | 'failed'
    | 'dismissed'
    | 'completed'
  >('ready');
  // Cleared callbacks may already be running; every exit must own its attempt.
  const approvalLifetimeRef = React.useRef(0);
  const closeTimeoutRef = React.useRef<ReturnType<typeof setTimeout>>();
  const mountedRef = React.useRef(true);

  const invalidateScheduledClose = useCallback(() => {
    approvalLifetimeRef.current += 1;
    if (closeTimeoutRef.current !== undefined) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = undefined;
    }
    return approvalLifetimeRef.current;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      invalidateScheduledClose();
    };
  }, [invalidateScheduledClose]);

  const ownsLifetime = (
    lifetime: number,
    action: typeof approvalActionRef.current
  ) =>
    mountedRef.current &&
    approvalLifetimeRef.current === lifetime &&
    approvalActionRef.current === action;
  const [initialLoading, setInitialLoading] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(
    'Transaction details are loading'
  );

  const handleReviewStateChange = useCallback((error: string | null) => {
    setReviewError(error);
  }, []);

  // Use shallow equality checks to prevent unnecessary re-renders
  const { activeAccount: activeAccountData, accounts } = useSelector(
    (state: RootState) => state.vault,
    (prev, next) =>
      prev.activeAccount?.type === next.activeAccount?.type &&
      prev.activeAccount?.id === next.activeAccount?.id &&
      prev.accounts === next.accounts
  );
  const activeAccount = accounts[activeAccountData.type][activeAccountData.id];
  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork,
    (prev, next) => prev?.chainId === next?.chainId && prev?.url === next?.url
  );

  const isPaymentSigner = usesP2MRPaymentSigner(
    activeAccountData.type,
    activeAccount,
    activeNetwork
  );

  // Handle initial data loading
  useEffect(() => {
    const processInitialData = async () => {
      try {
        // Small delay to ensure data is properly loaded
        await new Promise((resolve) => setTimeout(resolve, 100));
        setInitialLoading(false);
      } catch (error) {
        console.error('Error processing initial data:', error);
        setInitialLoading(false);
      }
    };

    if (data) {
      processInitialData();
    } else {
      setInitialLoading(false);
    }
  }, [data]);

  const onSubmit = async () => {
    if (!mountedRef.current || approvalActionRef.current !== 'ready') return;
    if (reviewError) {
      setErrorMessage(reviewError);
      return;
    }

    const lifetime = invalidateScheduledClose();
    approvalActionRef.current = 'submitting';
    setErrorMessage('');
    setLoading(true);

    try {
      let response = null;

      if (!signOnly) {
        // Use atomic operation for all wallets (sign + send + save)
        response = await controllerEmitter(
          ['wallet', 'signSendAndSaveTransaction'],
          [
            {
              psbt: data,
              expectedContext: data.approvedContext,
              isTrezor: activeAccount.isTrezorWallet,
              isLedger: activeAccount.isLedgerWallet,
            },
          ],
          activeAccount.isTrezorWallet || activeAccount.isLedgerWallet
            ? 300000 // 5 minutes timeout for hardware wallet operations
            : SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS,
          false
        );
      } else {
        // Sign-only flow
        response = await controllerEmitter(
          ['wallet', 'signSyscoinPsbt'],
          [
            {
              psbt: data,
              expectedContext: data.approvedContext,
              isTrezor: activeAccount.isTrezorWallet,
              isLedger: activeAccount.isLedgerWallet,
            },
          ],
          activeAccount.isTrezorWallet || activeAccount.isLedgerWallet
            ? 300000 // 5 minutes timeout for hardware wallet operations
            : SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS,
          false
        );
      }
      if (!ownsLifetime(lifetime, 'submitting')) return;
      // Show success toast
      alert.success(
        signOnly
          ? t('transactions.theDappHas')
          : t('transactions.youCanCheckYour')
      );

      approvalActionRef.current = 'completed';
      setConfirmed(true);
      setLoading(false);

      // Close window
      closeTimeoutRef.current = setTimeout(() => {
        if (!ownsLifetime(lifetime, 'completed')) return;
        approvalActionRef.current = 'dismissed';
        closeTimeoutRef.current = undefined;
        dispatchBackgroundEvent(`${eventName}.${host}`, response);
        window.close();
      }, 2000);
    } catch (error: any) {
      if (!ownsLifetime(lifetime, 'submitting')) return;
      // A rejected response or timeout after invoking the atomic sender does
      // not prove that publication failed. Only its explicit pre-send marker
      // allows reporting a definite failure.
      if (!signOnly && error?.transactionNotBroadcast !== true) {
        approvalActionRef.current = 'outcome-unknown';
        setSubmissionNotice({
          rateLimited: error?.code === 'UTXO_SUBMISSION_RATE_LIMITED',
          txid: error?.txid,
        });
        setErrorMessage('');
        setLoading(false);
        return;
      }
      let message = '';
      const describeFailure = (description: string) => {
        message = description;
      };

      // Create custom alert object that routes to appropriate display method
      const customAlert = {
        error: describeFailure,
        info: describeFailure,
        warning: describeFailure,
        success: (msg: string) => alert.success(msg),
      };

      // Handle all errors with centralized handler
      handleTransactionError(
        error,
        customAlert,
        t,
        activeAccount,
        activeNetwork,
        undefined, // basicTxValues not available in this context (Sign.tsx doesn't have fee/amount info)
        sanitizeErrorMessage
      );

      message ||=
        sanitizeErrorMessage(error) || t('transactions.signatureFailed');
      approvalActionRef.current = 'failed';
      // Deliver the outcome before the modal gives the user a way to close.
      dispatchBackgroundEvent(`${eventName}.${host}`, {
        type: UTXO_APPROVAL_FAILED,
        code: isUserCancellationError(error) ? 4001 : -32603,
        message,
      });
      setErrorMessage(message);
      setLoading(false);
    }
  };

  const handleDismiss = () => {
    if (
      !mountedRef.current ||
      !['ready', 'outcome-unknown', 'failed'].includes(
        approvalActionRef.current
      )
    )
      return;
    const lifetime = invalidateScheduledClose();
    approvalActionRef.current = 'dismissed';
    setClosing(true);
    if (ownsLifetime(lifetime, 'dismissed')) window.close();
  };

  return (
    <>
      <ErrorModal
        show={Boolean(errorMessage) && !closing}
        onClose={handleDismiss}
        title={t(signOnly ? 'transactions.signatureFailed' : 'send.sendError')}
        description={signOnly ? t('transactions.sorryWeCould') : undefined}
        log={errorMessage || '...'}
        buttonText={t('buttons.ok')}
      />

      {initialLoading ? (
        <div className="flex items-center justify-center min-h-[400px]">
          <LoadingComponent />
        </div>
      ) : (
        <div
          data-psbt-sign
          className="flex flex-col w-full flex-1 min-h-0 overflow-hidden"
        >
          {/* Main scrollable content area */}
          <div className="flex-1 min-h-0 overflow-y-auto pb-4 remove-scrollbar">
            {/* Header Section */}
            <div className="flex flex-col w-full items-center justify-center px-6 py-8">
              <div className="w-16 h-16 relative p-4 mb-6 rounded-full bg-gradient-to-r from-[#284F94] from-[25.72%] to-[#FE0077] to-[141.55%]">
                <img
                  className="absolute inset-0 w-full h-full p-4"
                  src="/assets/all_assets/signature.svg"
                  alt=""
                />
              </div>
              <h1 className="text-center text-xl font-semibold text-white mb-2">
                {t('transactions.signatureRequest')}
              </h1>
              <p className="text-sm text-gray-300 text-center">
                {t('transactions.confirmToProceed')}
              </p>
              {host && (
                <p className="text-xs text-gray-400 text-center mt-1">
                  {t('send.from')} <span className="font-medium">{host}</span>
                </p>
              )}
            </div>

            {/* Transaction Details Section */}
            <div className="w-full">
              <SyscoinTransactionDetailsFromPSBT
                psbt={data}
                showTechnicalDetails={false}
                showTransactionOptions={false}
                onReviewStateChange={handleReviewStateChange}
              />
            </div>
          </div>

          {/* Fixed button container at bottom */}
          <PageActionFooter className="bg-bkg-3 border-t border-brand-gray300 px-4 py-3 shadow-lg z-50">
            <DeviceWaitingBanner account={activeAccount} show={loading} />
            {isPaymentSigner && (
              <>
                <p className="mb-2 text-center text-sm text-content-secondary">
                  {t('settings.p2mrSigningConsent')}
                </p>
                <PqSigningOverlay
                  show={loading}
                  title={t('settings.slhDsaSigningInProgress')}
                  subtitle={t('settings.slhDsaSigningOverlayDescription')}
                />
              </>
            )}
            {submissionNotice && (
              <p
                role="status"
                className="mb-3 whitespace-pre-line select-text rounded-lg border border-brand-yellowInfo p-3 text-center text-sm text-white [overflow-wrap:anywhere]"
              >
                {submissionNotice.rateLimited
                  ? utxoRateLimitMessage(t, submissionNotice.txid)
                  : t('transactions.replay.unknown')}
              </p>
            )}
            <div className="flex gap-3 justify-center">
              <Button
                variant="secondary"
                type="button"
                disabled={loading || closing || confirmed}
                onClick={handleDismiss}
              >
                {t(submissionUnknown ? 'buttons.close' : 'buttons.cancel')}
              </Button>

              <Button
                variant="primary"
                type="submit"
                disabled={
                  closing ||
                  confirmed ||
                  submissionUnknown ||
                  Boolean(errorMessage) ||
                  Boolean(reviewError)
                }
                loading={loading}
                onClick={onSubmit}
              >
                {signOnly ? t('send.sign') : t('buttons.confirm')}
              </Button>
            </div>
          </PageActionFooter>
        </div>
      )}
    </>
  );
};

// Memoize the component to prevent unnecessary re-renders during rapid polling
export default React.memo(
  Sign,
  (prevProps, nextProps) =>
    // Only re-render if signOnly prop changes
    prevProps.signOnly === nextProps.signOnly
);
