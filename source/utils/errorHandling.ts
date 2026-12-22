// Utility functions for handling transaction errors with specific messaging
import {
  UTXO_FUNDING_UNAVAILABLE,
  utxoAdmissionNotice,
} from '../shared/utxoSendErrors';
import {
  EVM_ASSET_REVIEW_MESSAGE,
  EVM_ASSET_REVIEW_REQUIRED,
  EVM_SIGNED_STORAGE_FULL,
  isSavedEvmNonceConflict,
  legacyEvmNonceErrorKey,
  WALLET_NETWORK_CATCHING_UP_MESSAGE,
} from 'utils/evmTransactionContext';
import { truncate } from 'utils/index';
import {
  isNativeGasError,
  isSLHDSALocalSignerMissingError,
  isSmartAccountPrefundError,
  isSmartAccountSignatureError,
  smartAccountPendingReviewKey,
} from 'utils/smartAccountErrors';
import { sanitizeSyscoinError } from 'utils/syscoinErrorSanitizer';
import { UTXO_SIGNING_CONTEXT_CHANGED } from 'utils/utxoSigningContext';

import { isSmartAccountPayerPendingError } from './smartAccount/executionSimulationError';

export { isSmartAccountPrefundError } from 'utils/smartAccountErrors';

/**
 * Error detection utilities for Pali wallet
 *
 * These functions use a hybrid approach:
 * 1. Check standardized error codes first (e.g., 4001 for user rejection)
 * 2. Fall back to message pattern matching for hardware wallets and legacy errors
 *
 * We can't use exact matching everywhere because:
 * - Hardware wallet errors vary by manufacturer, browser API, and locale
 * - Some errors come from third-party libraries we don't control
 * - Error messages may be translated or vary by browser
 *
 * Security note: We limit pattern matching to specific known patterns
 * to avoid false positives that could be exploited. Where possible,
 * we use word boundaries (\b) and limit the scope of matches.
 *
 * Error codes reference:
 * - 4001: User rejected request (EIP-1193)
 * - TRANSACTION_CREATION_FAILED: Syscoin transaction building failed
 * - TRANSACTION_SEND_FAILED: Syscoin transaction broadcast failed
 * - INSUFFICIENT_FUNDS: Not enough balance for transaction + fee
 */

export const isBlacklistError = (error: any): boolean =>
  error?.message?.includes('Transaction blocked:') ||
  error?.message?.includes('Token approval blocked:') ||
  error?.message?.includes('Token transfer blocked:') ||
  error?.message?.includes('Connection blocked:');

export const isUserCancellationError = (error: any): boolean => {
  // Standard provider rejection or typed local hardware cancellation.
  if (error?.code === 4001 || error?.code === 'HARDWARE_REQUEST_CANCELLED')
    return true;

  const message = error?.message || '';
  const lowerMessage = message.toLowerCase();

  // Check for specific messages used by ethErrors.provider.userRejectedRequest
  if (
    message === 'User rejected the request.' ||
    message === 'User closed popup window'
  ) {
    return true;
  }

  // Hardware wallet specific patterns
  // We need substring matching here because hardware wallet errors vary by:
  // - Device manufacturer (Ledger vs Trezor)
  // - Browser API (WebUSB vs WebHID)
  // - Language/locale
  // But we limit to specific known patterns to avoid false positives
  if (
    // User action patterns
    lowerMessage.includes('user rejected') ||
    lowerMessage.includes('user cancelled') ||
    lowerMessage.includes('user canceled') ||
    lowerMessage.includes('denied by the user') ||
    lowerMessage.includes('action cancelled') ||
    // Single word patterns but only at word boundaries to avoid false matches
    /\bcancelled\b/.test(lowerMessage) ||
    /\bcanceled\b/.test(lowerMessage)
  ) {
    return true;
  }

  // Check error names for hardware wallet cancellations
  const errorName = error?.name || '';
  if (
    errorName === 'TransportError' ||
    errorName === 'NotAllowedError' ||
    errorName === 'AbortError' ||
    errorName === 'UserCancel' ||
    errorName === 'DOMException'
  ) {
    // WebHID cancellation
    return true;
  }

  return false;
};

export const isDeviceLockedError = (error: any): boolean => {
  const message = error?.message || '';
  const lowerMessage = message.toLowerCase();

  // Check for specific locked device messages found in codebase
  return (
    lowerMessage.includes('locked device') ||
    lowerMessage.includes('ledger device locked') ||
    lowerMessage.includes('ledger device is locked') ||
    message === 'Device is locked' ||
    message === 'Please unlock your device'
  );
};

export const isBlindSigningError = (error: any): boolean => {
  const message = error?.message || '';
  const lowerMessage = message.toLowerCase();

  // Check for blind signing messages (maintain original patterns from codebase)
  return (
    lowerMessage.includes('please enable blind signing') ||
    lowerMessage.includes('blind signing') ||
    lowerMessage.includes('enable contract data')
  );
};

/**
 * Detect common EVM insufficient funds errors from providers/libraries
 * Covers patterns like:
 *  - "insufficient funds for gas * price + value"
 *  - "insufficient funds for intrinsic transaction cost"
 *  - Ethers.js Logger error code: INSUFFICIENT_FUNDS
 */
export const isEvmInsufficientFundsError = (error: any): boolean => {
  const message = error?.message || '';
  const lowerMessage = message.toLowerCase();

  if (error?.code === 'INSUFFICIENT_FUNDS') return true;

  return (
    lowerMessage.includes('insufficient funds') ||
    lowerMessage.includes('insufficient funds for gas * price + value') ||
    lowerMessage.includes(
      'insufficient funds for intrinsic transaction cost'
    ) ||
    lowerMessage.includes('base fee exceeds gas limit')
  );
};

export const isSyscoinLibError = (error: any): boolean =>
  // Check for structured Syscoin library errors
  error?.code === 'SYSCOIN_ERROR' ||
  error?.type === 'SyscoinLibError' ||
  // Check for specific error codes from syscoinjs-lib
  [
    'INSUFFICIENT_FUNDS',
    'SUBTRACT_FEE_FAILED',
    'TRANSACTION_CREATION_FAILED',
    'TRANSACTION_SEND_FAILED',
    'INVALID_INPUTS',
    'INVALID_ADDRESS',
    'NETWORK_ERROR',
  ].includes(error?.code);

/**
 * Handle transaction errors with specific messaging for all known error types
 * @param error - The error object
 * @param alert - Alert utility functions
 * @param t - Translation function
 * @param activeAccount - Account info for device-specific checks
 * @param activeNetwork - Network info for currency display in Syscoin errors
 * @param basicTxValues - Transaction values for fee-based error logic
 * @param sanitizeErrorMessage - Optional function to sanitize Syscoin errors
 * @returns true if error was handled specifically, false if generic handling needed
 */
export const handleTransactionError = (
  error: any,
  alert: any,
  t: any,
  activeAccount?: any,
  activeNetwork?: any,
  basicTxValues?: any,
  sanitizeErrorMessage?: (errorInput: any) => string
): boolean => {
  const message = typeof error === 'string' ? error : error?.message;
  const admission = utxoAdmissionNotice(error);
  if (admission) {
    alert.error(t(admission.key, { txid: admission.txid }));
    return true;
  }
  if (
    error?.code === UTXO_FUNDING_UNAVAILABLE &&
    error?.transactionNotBroadcast === true
  ) {
    alert.error(t('send.utxoFundingUnavailable'));
    return true;
  }
  if (
    error?.code === EVM_SIGNED_STORAGE_FULL &&
    error?.transactionNotBroadcast === true
  ) {
    alert.error(t('send.signedStorageFull'));
    return true;
  }
  if (
    error?.transactionNotBroadcast !== false &&
    ((error?.code === EVM_ASSET_REVIEW_REQUIRED &&
      error?.transactionNotBroadcast === true) ||
      message === EVM_ASSET_REVIEW_MESSAGE)
  ) {
    alert.error(t('send.maxBalanceReviewRequired'));
    return true;
  }
  const pendingKey = smartAccountPendingReviewKey(error);
  if (pendingKey) {
    alert.error(t(pendingKey));
    return true;
  }
  const legacyNonceKey = legacyEvmNonceErrorKey(error);
  if (legacyNonceKey) {
    alert.error(t(legacyNonceKey));
    return true;
  }
  if (isSavedEvmNonceConflict(error)) {
    alert.error(t('send.savedNonceConflict'));
    return true;
  }
  if (
    error?.code === 'UTXO_FEE_RATE_EXCEEDED' ||
    message ===
      'Transaction fee exceeds the wallet safety limit. Lower the fee and try again.'
  ) {
    alert.error(t('send.utxoEffectiveFeeTooHigh'));
    return true;
  }
  if (
    error?.code === 'PAYMENT_HISTORY_PENDING' ||
    error?.message === 'Checking SYS change history. Refresh to continue.'
  ) {
    alert.error(t('send.paymentHistoryPending'));
    return true;
  }
  if (
    error?.code === 'UTXO_NETWORK_CATCHING_UP' ||
    error?.message === WALLET_NETWORK_CATCHING_UP_MESSAGE
  ) {
    alert.error(t('send.networkCatchingUp'));
    return true;
  }
  // The exact upstream messages are retained for IPC implementations that
  // normalize Error objects to their message and omit custom properties.
  if (
    error?.code === 'PSBT_ACCOUNT_SCOPE_MISMATCH' ||
    [
      'PSBT input is outside the approved account',
      'Trezor returned a different unsigned transaction',
      'Trezor changed an already-finalized input',
      'Trezor external input has an invalid prevout',
      'Trezor external input is missing its prevout',
    ].includes(error?.message)
  ) {
    alert.error(t('transactions.psbtAccountScopeError'));
    return true;
  }
  if (
    error?.code === 'PSBT_SIGNING_CONTEXT_CHANGED' ||
    error?.message === UTXO_SIGNING_CONTEXT_CHANGED ||
    error?.message === 'Wallet signing context changed'
  ) {
    alert.error(t('transactions.psbtSigningContextChanged'));
    return true;
  }
  // Handle structured errors from syscoinjs-lib first
  if (isSyscoinLibError(error) && activeNetwork) {
    const sanitizedError = sanitizeSyscoinError(error);

    switch (sanitizedError.code) {
      case 'INSUFFICIENT_FUNDS':
        alert.error(
          t('send.insufficientFundsDetails', {
            shortfall: sanitizedError.shortfall?.toFixed(8) || '0',
            currency: activeNetwork.currency.toUpperCase(),
          })
        );
        return true;

      case 'SUBTRACT_FEE_FAILED':
        alert.error(
          t('send.subtractFeeFailedDetails', {
            fee: sanitizedError.fee?.toFixed(8) || '0',
            remainingFee: sanitizedError.remainingFee?.toFixed(8) || '0',
            currency: activeNetwork.currency.toUpperCase(),
          })
        );
        return true;

      case 'INVALID_FEE_RATE':
        alert.error(t('send.invalidFeeRate'));
        return true;

      case 'INVALID_AMOUNT':
        alert.error(t('send.invalidAmount'));
        return true;

      case 'INVALID_ASSET_ALLOCATION':
        alert.error(
          t('send.invalidAssetAllocation', {
            guid: sanitizedError.details || t('components.unknown'),
          })
        );
        return true;

      case 'TRANSACTION_SEND_FAILED':
        // Parse error message to extract meaningful part - sanitized message is already safe
        let errorMsg = sanitizedError.message || '';
        try {
          // Check if the sanitized message contains JSON error details
          const detailsMatch = errorMsg.match(/Details:\s*({.*})/);
          if (detailsMatch) {
            const errorDetails = JSON.parse(detailsMatch[1]);
            if (errorDetails.error && sanitizeErrorMessage) {
              // Re-sanitize the extracted error in case it contains unsafe content
              errorMsg = t('send.transactionFailureDetails', {
                message: sanitizeErrorMessage(errorDetails.error),
                interpolation: { escapeValue: false },
              });
            }
          }
        } catch (e) {
          // If parsing fails, use the sanitized message
        }

        alert.error(
          t('send.transactionSendFailed', {
            message: errorMsg,
          })
        );
        return true;

      default:
        if (basicTxValues && basicTxValues.fee > 0.00001) {
          alert.error(
            `${truncate(sanitizedError.message || '', 166)} ${t(
              'send.reduceFee'
            )}`
          );
        } else {
          const confirmErrorMessage = t(
            'send.transactionCreationFailureDetails',
            {
              code: sanitizedError.code,
              message: sanitizedError.message,
              interpolation: { escapeValue: false },
            }
          );
          alert.error(confirmErrorMessage);
        }
        return true;
    }
  }

  // Handle blacklist errors with specific messages
  if (isBlacklistError(error)) {
    alert.error(
      error.code === 'PALI_TOKEN_RECIPIENT_BLOCKED'
        ? t('blacklist.tokenRecipientBlocked', {
            reason:
              error.recipientBlockReason || t('blacklist.recipientBlacklisted'),
            severity: error.recipientBlockSeverity,
            interpolation: { escapeValue: false },
          })
        : error.message
    );
    return true;
  }

  if (isSLHDSALocalSignerMissingError(error)) {
    alert.error(t('settings.slhDsaLocalSignerMissing'));
    return true;
  }

  // Handle user cancellation gracefully
  if (isUserCancellationError(error)) {
    alert.info(t('transactions.transactionCancelled'));
    return true;
  }

  // Handle device locked
  if (isDeviceLockedError(error)) {
    alert.warning(t('settings.lockedDevice'));
    return true;
  }

  if (isSmartAccountPayerPendingError(error)) {
    alert.error(t('send.smartAccountPayerPending'));
    return true;
  }

  // Handle smart-account signature validation failures (ERC-4337 AA24)
  // before generic fund checks: a rejected signature is not a gas problem
  if (activeAccount?.isSmartAccount && isSmartAccountSignatureError(error)) {
    alert.error(t('send.smartAccountSignatureError'));
    return true;
  }

  // Handle EVM insufficient funds errors (gas/value). The broader AA helpers
  // (AA21 prefund / native-gas markers, including generic "insufficient
  // balance" text) are scoped to smart accounts so a token-balance revert on
  // an EOA send isn't mislabeled as a gas problem
  if (
    isEvmInsufficientFundsError(error) ||
    (activeAccount?.isSmartAccount &&
      (isSmartAccountPrefundError(error) || isNativeGasError(error)))
  ) {
    // Show a concise message that clearly points to gas fees requirement
    alert.error(t('send.insufficientFundsForGas'));
    return true;
  }

  // Handle Ledger blind signing requirement (device-specific check)
  if (activeAccount?.isLedgerWallet && isBlindSigningError(error)) {
    alert.warning(t('settings.ledgerBlindSigning'));
    return true;
  }

  // Handle Syscoin library errors with sanitized messages
  if (isSyscoinLibError(error) && sanitizeErrorMessage) {
    const sanitizedMessage = sanitizeErrorMessage(error);
    alert.error(sanitizedMessage);
    return true;
  }

  return false; // Generic error should be handled by caller
};
