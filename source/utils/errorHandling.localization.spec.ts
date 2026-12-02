import { createInstance } from 'i18next';

import de from 'assets/locales/de.json';
import en from 'assets/locales/en.json';
import es from 'assets/locales/es.json';
import fr from 'assets/locales/fr.json';
import ja from 'assets/locales/ja.json';
import ko from 'assets/locales/ko.json';
import pt from 'assets/locales/pt.json';
import ru from 'assets/locales/ru.json';
import zh from 'assets/locales/zh.json';

import { handleTransactionError, isBlacklistError } from './errorHandling';
import {
  EVM_ASSET_REVIEW_MESSAGE,
  EVM_ASSET_REVIEW_REQUIRED,
  EVM_SIGNED_STORAGE_FULL,
} from './evmTransactionContext';
import { SmartAccountPayerPendingError } from './smartAccount/executionSimulationError';
import { getSmartAccountActionErrorMessage } from './smartAccountErrors';
import { sanitizeErrorMessage } from './syscoinErrorSanitizer';

jest.mock('utils/index', () => ({ truncate: (text: string) => text }));

const resources = Object.fromEntries(
  Object.entries({ en, es, pt, fr, de, zh, ja, ko, ru }).map(
    ([lng, translation]) => [lng, { translation }]
  )
);
describe.each(Object.keys(resources))(
  '%s transaction error presentation',
  (lng) => {
    const i18n = createInstance();
    beforeAll(() =>
      i18n.init({
        resources,
        lng,
        initImmediate: false,
        fallbackLng: false,
        interpolation: { escapeValue: true },
      })
    );
    it('distinguishes a previous UTXO submission from a local storage failure', () => {
      const alert = { error: jest.fn() };
      const txid = 'ab'.repeat(32);
      const duplicate = {
        code: 'UTXO_SIGNED_RECORD_ALREADY_RETAINED',
        transactionNotBroadcast: true,
        txid,
      };
      expect(handleTransactionError(duplicate, alert, i18n.t)).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.utxoAlreadyRecorded', { txid })
      );
      expect(alert.error.mock.calls[0][0]).toContain(txid);
      const storageErrors = {
        UTXO_SIGNED_RECORD_CAPACITY: 'send.signedStorageFull',
        UTXO_SIGNED_RECORD_CORRUPT: 'send.utxoActivityUnavailable',
        UTXO_SIGNED_RECORD_REOPEN_REQUIRED: 'send.utxoActivityUnavailable',
        UTXO_SIGNED_RECORD_CONFLICT: 'send.utxoActivityUnavailable',
      } as const;
      for (const [code, key] of Object.entries(storageErrors)) {
        expect(
          handleTransactionError(
            { code, transactionNotBroadcast: true },
            alert,
            i18n.t
          )
        ).toBe(true);
        expect(alert.error).toHaveBeenLastCalledWith(
          i18n.t(key as (typeof storageErrors)[keyof typeof storageErrors])
        );
      }
    });
    it('shows localized waiting guidance for an unknown payer predecessor', () => {
      const alert = { error: jest.fn() };
      const error = new SmartAccountPayerPendingError();
      expect(handleTransactionError(error.message, alert, i18n.t)).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.smartAccountPayerPending')
      );
    });

    it('localizes pending Smart Account state in send and policy actions', () => {
      const message = 'SMART_ACCOUNT_PENDING_STATE';
      for (const error of [
        new Error(message),
        { message, transactionNotBroadcast: true },
        message,
      ]) {
        const alert = { error: jest.fn() };
        const guidance = i18n.t('send.smartAccountPendingReview');
        expect(handleTransactionError(error, alert, i18n.t)).toBe(true);
        expect(alert.error).toHaveBeenCalledWith(guidance);
        expect(getSmartAccountActionErrorMessage(error, i18n.t)).toBe(guidance);
      }
      const unknown = { message, transactionNotBroadcast: false };
      const alert = { error: jest.fn() };
      expect(handleTransactionError(unknown, alert, i18n.t)).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('transactions.replay.unknown')
      );
      expect(getSmartAccountActionErrorMessage(unknown, i18n.t)).toBe(
        i18n.t('transactions.replay.unknown')
      );
      const wrapped = new Error(`RPC failed: ${message}`);
      expect(getSmartAccountActionErrorMessage(wrapped, i18n.t)).toBe(
        wrapped.message
      );
      expect(i18n.exists('send.smartAccountPendingReview')).toBe(true);
    });

    it('routes a definite saved-nonce conflict to localized Activity guidance', () => {
      const alert = { error: jest.fn() };
      expect(
        handleTransactionError(
          {
            code: 'EVM_SIGNED_RECORD_NONCE_CONFLICT',
            transactionNotBroadcast: true,
          },
          alert,
          i18n.t
        )
      ).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.savedNonceConflict')
      );
      expect(i18n.exists('send.savedNonceConflict')).toBe(true);
    });

    it('localizes verified storage capacity only for a definite no-broadcast response', () => {
      const alert = { error: jest.fn() };
      expect(
        handleTransactionError(
          { code: EVM_SIGNED_STORAGE_FULL, transactionNotBroadcast: true },
          alert,
          i18n.t
        )
      ).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.signedStorageFull')
      );
      expect(i18n.exists('send.signedStorageFull')).toBe(true);
      const rejected = { error: jest.fn() };
      handleTransactionError(
        { code: EVM_SIGNED_STORAGE_FULL, transactionNotBroadcast: false },
        rejected,
        i18n.t
      );
      expect(rejected.error).not.toHaveBeenCalledWith(
        i18n.t('send.signedStorageFull')
      );
    });
    it('localizes asset review failures from typed and message-only IPC', () => {
      for (const error of [
        { code: EVM_ASSET_REVIEW_REQUIRED, transactionNotBroadcast: true },
        { message: EVM_ASSET_REVIEW_MESSAGE },
        EVM_ASSET_REVIEW_MESSAGE,
      ]) {
        const alert = { error: jest.fn() };
        expect(handleTransactionError(error, alert, i18n.t)).toBe(true);
        expect(alert.error).toHaveBeenCalledWith(
          i18n.t('send.maxBalanceReviewRequired')
        );
      }
      expect(i18n.exists('send.maxBalanceReviewRequired')).toBe(true);
      const unknown = { error: jest.fn() };
      handleTransactionError(
        {
          code: EVM_ASSET_REVIEW_REQUIRED,
          message: EVM_ASSET_REVIEW_MESSAGE,
          transactionNotBroadcast: false,
        },
        unknown,
        i18n.t
      );
      expect(unknown.error).not.toHaveBeenCalledWith(
        i18n.t('send.maxBalanceReviewRequired')
      );
    });

    it('presents typed hardware cancellation as a localized neutral notice', () => {
      const alert = { error: jest.fn(), info: jest.fn() };
      expect(
        handleTransactionError(
          {
            code: 'HARDWARE_REQUEST_CANCELLED',
            message: 'Ledger window was closed',
          },
          alert,
          i18n.t
        )
      ).toBe(true);
      expect(alert.info).toHaveBeenCalledWith(
        i18n.t('transactions.transactionCancelled')
      );
      expect(alert.error).not.toHaveBeenCalled();
    });

    it('localizes the local recipient refusal while retaining classifier, raw reason and severity', () => {
      const error = Object.assign(
        new Error('Token transfer blocked: provider A&B. Severity: high.'),
        {
          code: 'PALI_TOKEN_RECIPIENT_BLOCKED',
          recipientBlockReason: 'provider A&B',
          recipientBlockSeverity: 'high',
        }
      );
      const raw = error.message;
      const alert = { error: jest.fn() };
      expect(isBlacklistError(error)).toBe(true);
      expect(handleTransactionError(error, alert, i18n.t)).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('blacklist.tokenRecipientBlocked', {
          reason: 'provider A&B',
          severity: 'high',
          interpolation: { escapeValue: false },
        })
      );
      expect(alert.error.mock.calls[0][0]).toContain('provider A&B');
      expect(error.message).toBe(raw);
      expect(isBlacklistError(error)).toBe(true);
    });
    it('keeps unrelated external blacklist text and codes intact', () => {
      const error = Object.assign(
        new Error('Transaction blocked: provider A&B'),
        { code: 4001 }
      );
      const alert = { error: jest.fn(), info: jest.fn() };
      expect(handleTransactionError(error, alert, i18n.t)).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(error.message);
      expect(alert.info).not.toHaveBeenCalled();
      expect(error.code).toBe(4001);
    });
    it('adds no extra interpolation-escaping pass to real structured broadcast details', () => {
      const error = {
        error: true,
        code: 'TRANSACTION_SEND_FAILED',
        message: 'Details: {"error":"provider A&B"}',
      };
      const before = JSON.stringify(error);
      const alert = { error: jest.fn() };
      expect(
        handleTransactionError(
          error,
          alert,
          i18n.t,
          undefined,
          { currency: 'SYS' },
          undefined,
          sanitizeErrorMessage
        )
      ).toBe(true);
      const inner = i18n.t('send.transactionFailureDetails', {
        message: 'provider A&B',
        interpolation: { escapeValue: false },
      });
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.transactionSendFailed', { message: inner })
      );
      expect(alert.error.mock.calls[0][0]).toContain('A&amp;B');
      expect(alert.error.mock.calls[0][0]).not.toContain('A&amp;amp;B');
      expect(JSON.stringify(error)).toBe(before);
    });
    it('retains the raw code and sanitizer output in the localized creation wrapper', () => {
      const error = {
        error: true,
        code: 'TRANSACTION_CREATION_FAILED',
        message: 'provider A&B',
      };
      const alert = { error: jest.fn() };
      expect(
        handleTransactionError(error, alert, i18n.t, undefined, {
          currency: 'SYS',
        })
      ).toBe(true);
      expect(alert.error).toHaveBeenCalledWith(
        i18n.t('send.transactionCreationFailureDetails', {
          code: error.code,
          message: error.message,
          interpolation: { escapeValue: false },
        })
      );
      expect(alert.error.mock.calls[0][0]).toContain('provider A&B');
    });
  }
);
