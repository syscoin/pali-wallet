import { HIDDEN_BALANCE, useBalancePrivacy } from '../platform/balancePrivacy';
import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import { SubmissionLeavePrompt } from './SubmissionLeavePrompt';
import { AUTOMATIC_FEE, snapshotUtxoFeeChoice, type UtxoFeeChoice } from '../../../../source/shared/transactionFeeChoice';
import { NativeP2MRSigningProgress } from './NativeP2MRSigningProgress';
import { NetworkFeeSheet } from './NetworkFeeSheet';
import { nativeI18n, useNativeTranslation } from '../platform/localization';
import { normalizeDecimalInput } from '../../../../source/shared/decimalInput';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { isAssetAmountEqualToBalance, toEightDecimalBuilderAmount } from '../../../../source/utils/syscoinAssetAmount';
import { UTXO_FUNDING_UNAVAILABLE, UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED, UTXO_REVIEW_FUNDING_CHANGED, utxoAdmissionNotice } from '../../../../source/shared/utxoSendErrors';
import { MIN_FUNDING_PROGRESS_PARENTS, type UtxoFundingProgress } from '../../../../source/shared/utxoFundingProgress';
import { snapshotUtxoRbf } from '../../../../source/shared/utxoTransactionOptions';

import { formatBaseUnits } from '../core/amounts';
import {
  Button,
  Card,
  Coin,
  colors,
  Header,
  IconButton,
  Notice,
  Screen,
  styles,
  Text,
} from '../ui';
import { NativeLedgerConnectionModal } from './NativeLedger';
import type { NativeLedgerConnectionView } from '../custody/ledgerAccounts';
import { IdleTextInput } from './IdleActivityBoundary';
import { UtxoRecipientQrScanner } from './UtxoRecipientQrScanner';
import type { NativeOperationCredential } from '../custody/types';
import type { NativeUnsignedSendDraft } from './sendNetworkDraft';

import type { UtxoNetwork } from '../core/utxoNetworks';
import type {
  NativeUtxoAsset,
  NativeUtxoReplacement,
  NativeUtxoReview,
  NativeUtxoSend,
} from '../custody/utxoSend';
const t = nativeI18n.t.bind(nativeI18n);

type ReviewedTransferSummary = Readonly<{
  recipient: NativeUtxoReview['outputs'][number];
  recipientLabel: string;
  assetDisplay?: NativeUtxoAsset;
  feeSatoshis: string;
}>;

type Outcome = Readonly<{
  txid: string;
  phase: 'submitted' | 'unknown';
  rateLimited?: boolean;
  summary?: ReviewedTransferSummary;
}>;

function summarizeReview(review: NativeUtxoReview): ReviewedTransferSummary {
  const recipient = review.outputs[0]!;
  return Object.freeze({
    recipientLabel: review.replacement?.mode === 'cancel' ? t('mobile.activityViews.nativeActivity.selfTransfer') : t('assetTransfer.recipient'),
    recipient: Object.freeze({
      address: recipient.address,
      amountSatoshis: recipient.amountSatoshis,
      ...(recipient.asset ? { asset: Object.freeze({ ...recipient.asset }) } : {}),
    }),
    ...(review.assetDisplay ? { assetDisplay: Object.freeze({ ...review.assetDisplay }) } : {}),
    feeSatoshis: review.feeSatoshis,
  });
}

function describe(error: unknown): string {
  const admission = utxoAdmissionNotice(error);
  if (admission) return t(admission.key, { txid: admission.txid });
  const code = error instanceof Error ? error.message : '';
  if (code === 'INVALID_CREDENTIAL') return t('mobile.accounts.invalidCredential');
  if (code === 'DEVICE_UNLOCK_UNAVAILABLE') return t('mobile.accounts.invalidCredential');
  if (code === UTXO_FUNDING_UNAVAILABLE) return t('send.utxoFundingUnavailable');
  if (code === UTXO_REVIEW_FUNDING_CHANGED) return t('send.utxoReviewedInputsChanged');
  if (code === 'AUTH_THROTTLED') return t('mobile.sendAssetViews.utxo.tooManyUnsuccessfulAuthorizationAttemptsWaitAFewMinutesThen');
  if (code === 'INVALID_INPUT')
    return t('mobile.sendAssetViews.utxo.enterAValidAddressAndAmountForThisNetwork');
  if (
    code === 'CANCELLED' ||
    code === 'NOT_READY'
  )
    return t('mobile.sendAssetViews.utxo.thisReviewIsNoLongerAvailableOpenANewReview');
  if (code === 'UTXO_OPTIONS_CHANGED') return t('mobile.sendAssetViews.utxo.transactionOptionsChangedReviewANewQuote');
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'UTXO_FEE_RATE_EXCEEDED') return t('send.utxoEffectiveFeeTooHigh');
    if (error.code === 'PAYMENT_HISTORY_PENDING') return t('send.paymentHistoryPending');
    if (error.code === 'UTXO_NETWORK_CATCHING_UP') return t('send.networkCatchingUp');
    if (error.code === 'UTXO_SIGNED_OUTPOINT_PENDING')
      return t('mobile.sendAssetViews.utxo.aSavedTransferUsesTheseFundsCheckItsStatusBefore');
    if (error.code === 'UTXO_POSSIBLE_SENTRY_COLLATERAL')
      return t('mobile.sendAssetViews.utxo.thisTransferWouldSpendAPossibleSentryCollateralOutput');
  }
  return t('mobile.sendAssetViews.utxo.paliCouldNotCompleteThisRequestTryAgainOrCheck');
}

export function NativeUtxoSendScreen({
  accountLabel,
  asset,
  network,
  open,
  onBack,
  ledgerConnection,
  initialDraft,
  beforeClose,
  maximumAmount,
  availableAmount,
  onChangeNetwork,
  draftNotice,
  onViewActivity,
  replacement,
  initialReplacementFeeChoice,
}: {
  accountLabel: string;
  ledgerConnection?: NativeLedgerConnectionView;
  initialDraft?: Readonly<{ recipient: string; amount: string; max?: boolean; rbf?: boolean; feeChoice?: UtxoFeeChoice }>;
  maximumAmount?: string;
  availableAmount?: string;
  onChangeNetwork?(draft: Extract<NativeUnsignedSendDraft, { kind: 'utxo' }>): void;
  draftNotice?: string;
  onViewActivity?(txid?: string): void;
  replacement?: NativeUtxoReplacement;
  initialReplacementFeeChoice?: UtxoFeeChoice;
  beforeClose?(): Promise<void>;
  asset?: NativeUtxoAsset;
  network: UtxoNetwork;
  open(assertCurrent: () => void): Promise<NativeUtxoSend>;
  onBack(submitted?: boolean): void;
}) {
  useNativeTranslation();
  const { hidden: hideBalances } = useBalancePrivacy();
  const [ledgerPicker, setLedgerPicker] = useState<NativeLedgerConnectionView | null>(null);
  const ledgerReady = useSyncExternalStore(
    (listener) => ledgerConnection?.subscribe(listener) ?? (() => undefined),
    () => ledgerConnection?.isConnected() ?? true,
    () => false,
  );
  const [send, setSend] = useState<NativeUtxoSend | null>(null);
  const [address, setAddress] = useState(initialDraft?.recipient ?? '');
  const [amount, setAmount] = useState(initialDraft?.amount ?? '');
  const [maximumSelected, setMax] = useState((initialDraft?.max ?? false) && (!asset ||
    maximumAmount !== undefined && isAssetAmountEqualToBalance(initialDraft?.amount ?? '', maximumAmount, asset.decimals)));
  const max = maximumSelected && (!asset || maximumAmount !== undefined &&
    isAssetAmountEqualToBalance(amount, maximumAmount, asset.decimals));
  const [rbf, setRbf] = useState(snapshotUtxoRbf(initialDraft?.rbf));
  const [advanced, setAdvanced] = useState(false);
  const [feeSelection, setFeeSelection] = useState({ open, network, choice: snapshotUtxoFeeChoice(initialReplacementFeeChoice ?? initialDraft?.feeChoice ?? AUTOMATIC_FEE) });
  const feeChoice = feeSelection.open === open && feeSelection.network === network ? feeSelection.choice : AUTOMATIC_FEE;
  const [feeDialog, setFeeDialog] = useState<{ open: typeof open; network: UtxoNetwork } | null>(null);
  const feeOpen = feeDialog?.open === open && feeDialog.network === network;
  const [phase, setPhase] = useState<'opening' | 'preparing' | 'confirming' | null>('opening');
  const [fundingProgress, setFundingProgress] = useState<UtxoFundingProgress | null>(null);
  const [closingHardware, setClosingHardware] = useState(false);
  const busy = phase !== null || closingHardware;
  const [review, setReview] = useState<NativeUtxoReview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | { previousTxid?: string }>('');
  const currentReview = useRef<NativeUtxoReview | null>(null);
  useLayoutEffect(() => {
    currentReview.current = review;
    return () => { currentReview.current = null; };
  }, [review]);
  const currentOutcome = useRef(outcome);
  useLayoutEffect(() => { currentOutcome.current = outcome; }, [outcome]);
  const owner = useRef({ revision: 0 });
  const draftRevision = useRef(0);
  const inFlight = useRef(false);
  const confirmation = useRef<symbol | null>(null);
  const [leavePrompt, setLeavePrompt] = useState<{
    attempt: symbol; open: typeof open; replacement: typeof replacement;
  } | null>(null);
  const closing = useRef(false);
  type ScanOwner = { network: UtxoNetwork; open: typeof open; revision: number; draft: number };
  const [scanner, setScanner] = useState<ScanOwner | null>(null);
  const scannerOwner = useRef<ScanOwner | null>(null);
  const currentNetwork = useRef({ network, open });
  const screenActive = useRef(false);
  useLayoutEffect(() => {
    screenActive.current = true;
    return () => { screenActive.current = false; scannerOwner.current = null; };
  }, [open]);
  useLayoutEffect(() => { currentNetwork.current = { network, open }; }, [network, open]);
  const closeScanner = () => { scannerOwner.current = null; setScanner(null); };
  useEffect(() => {
    const lifetime = owner.current;
    const revision = ++lifetime.revision;
    let local: NativeUtxoSend | undefined;
    const check = () => {
      if (lifetime.revision !== revision) throw new Error('CANCELLED');
    };
    void open(check)
      .then((opened) => {
        local = opened;
        if (lifetime.revision !== revision) {
          opened.cancel();
          return;
        }
        setSend(opened);
      })
      .catch((cause) => {
        if (lifetime.revision === revision) setError(describe(cause));
      })
      .finally(() => {
        if (lifetime.revision === revision) setPhase(null);
      });
    return () => {
      scannerOwner.current = null;
      confirmation.current = null;
      lifetime.revision++;
      local?.cancel();
    };
  }, [open, replacement]);
  const leave = (done: () => void) => {
    if (closing.current) return;
    closeScanner(); Keyboard.dismiss();
    screenActive.current = false;
    send?.cancel();
    if (!beforeClose) { done(); return; }
    closing.current = true;
    setClosingHardware(true);
    const revision = owner.current.revision;
    void Promise.resolve().then(beforeClose).then(() => {
      if (owner.current.revision === revision) done();
    }, () => {
      if (owner.current.revision === revision) {
        screenActive.current = true;
        closing.current = false;
        setClosingHardware(false);
        setError(t('mobile.sendAssetViews.evm.theHardwareRequestIsStillClosingTryAgain'));
      }
    });
  };
  const close = () => {
    if (scannerOwner.current) { closeScanner(); return; }
    if (confirmation.current) { setLeavePrompt({ attempt: confirmation.current, open, replacement }); return; }
    if (!outcome && review && !busy) {
      closeScanner(); send?.cancel(); setReview(null); setError(''); return;
    }
    leave(() => onBack(outcome?.phase === 'submitted'));
  };
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        close();
        return true;
      }
    );
    return () => subscription.remove();
  });
  const run = (operation: 'preparing' | 'confirming', work: (current: () => boolean) => Promise<void>, summary?: ReviewedTransferSummary) => {
    if (inFlight.current || closing.current) return;
    const revision = owner.current.revision, draft = draftRevision.current,
      current = () => revision === owner.current.revision && draft === draftRevision.current;
    inFlight.current = true;
    setFundingProgress(null);
    setPhase(operation);
    setError('');
    Keyboard.dismiss();
    void work(current)
      .catch((cause) => {
        if (!current()) return;
        if (
          cause &&
          typeof cause === 'object' &&
          'code' in cause &&
          (cause.code === 'UTXO_SUBMISSION_UNKNOWN' || cause.code === 'UTXO_SUBMISSION_RATE_LIMITED') &&
          'txid' in cause &&
          typeof cause.txid === 'string'
        ) {
          setOutcome({ phase: 'unknown', rateLimited: cause.code === 'UTXO_SUBMISSION_RATE_LIMITED', txid: cause.txid, ...(summary ? { summary } : {}) });
          return;
        }
        if (operation === 'preparing' && cause?.code === UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED) {
          setError({ previousTxid: typeof cause.txid === 'string' && /^[0-9a-f]{64}$/.test(cause.txid) ? cause.txid : undefined });
          return;
        }
        const code = cause instanceof Error ? cause.message : '';
        setError(replacement && (code === 'NOT_READY' || code === 'CANCELLED')
          ? t(code === 'NOT_READY' ? 'transactions.utxoReplacement.unavailable' : 'transactions.utxoReplacement.reviewExpired')
          : describe(cause));
      })
      .finally(() => {
        inFlight.current = false;
        if (revision === owner.current.revision) setPhase(null);
      });
  };
  const invalidateDraft = () => {
    closeScanner();
    draftRevision.current++;
    send?.cancel();
    setReview(null);
    setError('');
  };
  let assetMaximumAvailable = false;
  if (asset && maximumAmount !== undefined) {
    try { toEightDecimalBuilderAmount(maximumAmount, asset.decimals); assetMaximumAvailable = true; } catch { /* Unavailable or zero inventory cannot select MAX. */ }
  }
  const symbol = asset?.symbol ?? network.symbol;
  const availableLabel = availableAmount === undefined
    ? t('mobile.accountPortfolio.balanceUnavailable')
    : t('mobile.sendAssetViews.utxo.availableAmount', { amount: hideBalances ? HIDDEN_BALANCE : availableAmount, symbol });
  const units = (value: string) =>
    `${formatBaseUnits(value, network.decimals)} ${network.symbol}`;
  const assetUnits = ({
    assetGuid,
    rawAmount,
  }: NonNullable<NativeUtxoReview['outputs'][number]['asset']>, display = review?.assetDisplay) => {
    if (display?.assetGuid === assetGuid)
      return `${formatBaseUnits(rawAmount, display.decimals)} ${
        display.symbol
      }`;
    return t('mobile.sendAssetViews.utxo.assetBaseUnits', { amount: rawAmount, assetId: assetGuid });
  };
  const recipient = review?.outputs[0];
  const amountHero = (summary: ReviewedTransferSummary, outcome = false) => (
    <View style={s.hero}>
      <Coin
        id={summary.recipient.asset ? 'spt' : network.id}
        asset={summary.recipient.asset ? { kind: 'spt', chainId: network.chainId, assetGuid: summary.recipient.asset.assetGuid, decimals: summary.assetDisplay?.decimals } : undefined}
        fallbackSymbol={summary.recipient.asset ? summary.assetDisplay?.symbol ?? 'SPT' : undefined}
        size={46}
      />
      <Text style={s.amount} testID={outcome ? 'native-utxo-outcome-amount' : undefined}>
        {summary.recipient.asset
          ? assetUnits(summary.recipient.asset, summary.assetDisplay)
          : units(summary.recipient.amountSatoshis)}
      </Text>
    </View>
  );
  const replacementTitle = replacement && t(replacement.mode === 'cancel' ? 'mobile.activityViews.nativeActivity.cancelPendingTransaction' : 'header.speedUp');
  const replacementInfo = replacement && <Card style={s.insetCard}>
    <Text style={styles.muted}>{t('transactions.utxoReplacement.originalTransaction')}</Text>
    <Text selectable style={s.address}>{replacement.txid}</Text>
    {review?.replacement && <>
      <Text style={styles.muted}>{t('transactions.utxoReplacement.originalFee')}</Text>
      <Text>{units(review.replacement.previousFeeSatoshis)}</Text>
    </>}
    <Text>{t(replacement.mode === 'cancel' ? 'transactions.utxoReplacement.cancelDescription' : 'transactions.utxoReplacement.speedUpDescription')}</Text>
  </Card>;
  const feeButton = <Button title={`${t('send.networkFee')} · ${t(feeChoice.kind === 'custom' ? 'mobile.feeChoice.custom' : feeChoice.kind === 'automatic' ? 'mobile.sendAssetViews.evm.automatic' : `send.${feeChoice.kind}`)}`}
    variant="secondary" size="compact" icon="settings" disabled={busy || !send} onPress={() => { closeScanner(); setFeeDialog({ open, network }); }} />;
  const subtitle = `${accountLabel} · ${network.name}${network.testnet ? ` · ${t('mobile.common.testNetwork')}` : ''}`;
  const confirmAuthenticated = (credential: NativeOperationCredential) => {
    if (!review || !send || currentReview.current !== review) return;
    const approved = review;
    const summary = summarizeReview(approved);
    run('confirming', async (current) => {
      const attempt = Symbol();
      confirmation.current = attempt;
      try {
        const { txid } = await send.confirm(approved, credential);
        if (current()) { setReview(null); setOutcome({ txid, phase: 'submitted', summary }); }
      } catch (cause) {
        const code = cause instanceof Error ? cause.message : '';
        if (!current()) throw cause;
        if (!send.isReviewCurrent(approved)) setReview(null);
        else if (code === 'CANCELLED') {
          setError(t('mobile.recoveryCopy.requestCancelled'));
          return;
        }
        throw cause;
      } finally {
        if (confirmation.current === attempt) {
          confirmation.current = null;
          setLeavePrompt(null);
        }
      }
    }, summary);
  };
  const confirm = review && (
    <Button
      title={t(phase === 'confirming' ? 'mobile.sentryViews.confirming' : replacement?.mode === 'cancel' ? 'mobile.sendAssetViews.evm.submitCancellation' : replacement ? 'mobile.sendAssetViews.evm.submitSpeedUp' : 'mobile.sendAssetViews.evm.confirmAndSend')}
      busy={busy}
      singleLine
      disabled={busy || !ledgerReady}
      onPress={() => {
        if (ledgerConnection && !ledgerConnection.isConnected()) return;
        setError(''); confirmAuthenticated({ method: 'device' });
      }}
      testID="native-utxo-confirm"
    />
  );
  const footer = outcome ? (
    <View style={s.card}>
      {onViewActivity && <Button title={t(outcome.rateLimited ? 'buttons.activity' : 'mobile.sendAssetViews.evm.viewTransaction')} disabled={busy} onPress={() => {
        if (!screenActive.current || inFlight.current || currentOutcome.current !== outcome || currentNetwork.current.network !== network) return;
        onViewActivity(outcome.txid);
      }} />}
      <Button title={t('mobile.common.done')} variant={onViewActivity ? 'secondary' : 'primary'} onPress={close} />
    </View>
  ) : review ? confirm : (
    <Button
      title={phase === 'opening' ? t('buttons.loading') : phase === 'preparing'
        ? fundingProgress ? t('send.verifyingFundsProgress', fundingProgress)
          : t(max && !asset ? 'send.verifyingBalance' : 'mobile.common.preparingReview')
        : t('mobile.smartSendViews.reviewTransfer')}
      busy={busy}
      singleLine
      compactTitle={phase === 'preparing' && fundingProgress ? `${fundingProgress.completed}/${fundingProgress.total}` : undefined}
      disabled={!send || busy || (!replacement && (!address.trim() || !(amount || max)))}
      onPress={() => {
        run('preparing', async (current) => {
          const active = () => current() && screenActive.current;
          const onFundingProgress = (completed: number, total: number) => {
            if (active() && total >= MIN_FUNDING_PROGRESS_PARENTS) setFundingProgress({ completed, total });
          };
          if (replacement) {
            try {
              const next = await send!.prepareReplacement(replacement, feeChoice, onFundingProgress);
              if (active()) setReview(next);
            } catch {
              if (active()) setError(t('transactions.utxoReplacement.unavailable'));
            }
            return;
          }
          const next = await send!.prepare({
            recipient: address,
            amount,
            max,
            asset,
            rbf,
            feeChoice,
          }, onFundingProgress);
          if (active()) setReview(next);
        });
      }}
      testID="native-utxo-review"
    />
  );
  if (scanner && scanner.network === network && scanner.open === open && !review && !outcome)
    return <UtxoRecipientQrScanner network={scanner.network} onClose={closeScanner} onScan={value => {
      if (!screenActive.current || scannerOwner.current !== scanner || currentNetwork.current.network !== scanner.network || currentNetwork.current.open !== scanner.open ||
          owner.current.revision !== scanner.revision || draftRevision.current !== scanner.draft || inFlight.current || closing.current) return;
      invalidateDraft(); setAddress(value);
    }} />;
  return (
    <SafeAreaView edges={['top', 'bottom']} style={s.safe}>
      <KeyboardAvoidingView
        style={s.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Screen footer={footer} scrollResetKey={outcome ? `outcome:${outcome.txid}` : review ? 'review' : 'draft'} gap={16}>
          <Header
            title={
              outcome
                ? t('mobile.sendAssetViews.evm.transferStatus')
                : replacementTitle ?? (review
                ? t('mobile.smartSendViews.reviewTransfer')
                : t('mobile.smartSendViews.sendSymbol', { symbol }))
            }
            subtitle={subtitle}
            onBack={close}
          />
          {typeof error === 'object' ? (
            <View style={s.card} accessibilityLiveRegion="polite">
              <Notice compact tone="amber" title={t('send.utxoPreviousSubmissionUnconfirmed')} />
              {error.previousTxid && <Text selectable style={s.address}>{t('send.transactionId')}: {error.previousTxid}</Text>}
              {onViewActivity && <Button title={t('buttons.activity')} variant="secondary" disabled={busy} onPress={() => {
                if (!screenActive.current || inFlight.current || currentNetwork.current.network !== network || currentNetwork.current.open !== open) return;
                leave(() => onViewActivity(error.previousTxid));
              }} />}
            </View>
          ) : !!error && (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.errorText}>{error}</Text>
          )}
          {ledgerConnection && !ledgerReady && review && !outcome && <Button
            title={t('mobile.accounts.connectLedger')} disabled={busy}
            onPress={() => { Keyboard.dismiss(); setLedgerPicker(ledgerConnection); }}
          />}
          {outcome ? (
            <>
              {outcome.summary && amountHero(outcome.summary, true)}
              <Notice
                title={
                  outcome.phase === 'unknown'
                    ? t('mobile.connections.psbt.submissionTitle')
                    : replacement?.mode === 'cancel'
                    ? t('mobile.sendAssetViews.evm.cancellationSubmitted')
                    : replacement ? t('transactions.utxoReplacement.submitted')
                    : t('mobile.sendAssetViews.utxo.submitted')
                }
                body={outcome.rateLimited ? t('transactions.replay.rateLimited') : outcome.phase === 'unknown'
                  ? t(replacement ? 'transactions.utxoReplacement.unknown' : 'mobile.sendAssetViews.evm.thisTransactionMayAlreadyHaveBeenSentCheckActivityBefore')
                  : replacement?.mode === 'cancel' ? t('transactions.transactionCancelSubmitted')
                  : onViewActivity ? t('mobile.sendAssetViews.evm.viewThisTransactionInActivityToTrackConfirmation') : undefined}
                tone={outcome.phase === 'unknown' ? 'amber' : undefined}
              />
              <Card>
                {outcome.summary && <>
                  <Text style={styles.muted}>{outcome.summary.recipientLabel}</Text>
                  <Text selectable style={s.address} testID="native-utxo-outcome-recipient">
                    {outcome.summary.recipient.address}
                  </Text>
                  {outcome.summary.recipient.asset && <>
                    <Text style={styles.muted}>{t('mobile.activityViews.utxoActivityScreen.assetId')}</Text>
                    <Text>{outcome.summary.recipient.asset.assetGuid}</Text>
                    <Text style={styles.muted}>{t('mobile.sendAssetViews.utxo.nativeAmountSentWithAsset')}</Text>
                    <Text testID="native-utxo-outcome-carrier">{units(outcome.summary.recipient.amountSatoshis)}</Text>
                  </>}
                  <Text style={styles.muted}>{t('send.networkFee')}</Text>
                  <Text testID="native-utxo-outcome-fee">{units(outcome.summary.feeSatoshis)}</Text>
                </>}
                <Text style={styles.muted}>{t('send.transactionId')}</Text>
                <Text selectable style={s.address}>
                  {outcome.txid}
                </Text>
              </Card>
            </>
          ) : review ? (
            <>
              {amountHero(summarizeReview(review))}
              {review.signsP2MRInputs && <Text style={styles.muted}>{t('settings.p2mrSigningConsent')}</Text>}
              {replacementInfo}
              <Card style={s.insetCard}>
                <Text style={styles.muted}>
                  {summarizeReview(review).recipientLabel}
                </Text>
                <Text
                  selectable
                  style={s.address}
                  testID="native-utxo-recipient"
                >
                  {recipient!.address}
                </Text>
                {recipient?.asset && (
                  <>
                    <Text style={styles.muted}>{t('mobile.activityViews.utxoActivityScreen.assetId')}</Text>
                    <Text>{recipient.asset.assetGuid}</Text>
                    <Text style={styles.muted}>
                      {t('mobile.sendAssetViews.utxo.nativeAmountSentWithAsset')}</Text>
                    <Text>{units(recipient.amountSatoshis)}</Text>
                  </>
                )}
                <Text style={styles.muted}>{t('send.networkFee')}</Text>
                <Text testID="native-utxo-fee">
                  {units(review.feeSatoshis)}
                </Text>
                {review.mayUseCompactSignature && <Text style={styles.muted}>{t('send.p2mrFeeBudget')}</Text>}
                <Text style={styles.muted}>{t('mobile.sendAssetViews.utxo.replacebyfee')}</Text>
                <Text>{review.transactionOptions.rbf ? t('components.enabled') : t('components.disabled')}</Text>
                {review.transactionOptions.zdag !== undefined && <>
                  <Text style={styles.muted}>{'Z-DAG'}</Text>
                  <Text>{review.transactionOptions.zdag ? t('components.enabled') : t('components.disabled')}</Text>
                </>}
                {review.transactionOptions.zdagUnavailable && <Notice title={t('mobile.sendAssetViews.utxo.zDAGUnavailable')}
                  body={t('mobile.sendAssetViews.utxo.zDAGIsUnavailableForThisTransactionSizeReplacebyfeeIsEnabled')} tone="amber" />}
                {review.outputs.slice(1).map((output, index) => (
                  <View key={index} style={s.card}>
                    <Text style={styles.muted}>
                      {t('buttons.change')} ·{' '}
                      {units(output.amountSatoshis)}
                    </Text>
                    {output.asset && <Text>{assetUnits(output.asset)}</Text>}
                    <Text selectable style={s.address}>
                      {output.address}
                    </Text>
                  </View>
                ))}
              </Card>
            </>
          ) : replacement ? (
            <>
              {replacementInfo}
              {feeButton}
            </>
          ) : (
            <>
              <Card style={s.networkCard}>
                <Coin id={network.id} size={32} />
                <View style={s.networkText}><Text style={s.networkName}>{network.name}</Text><Text style={s.available}>{network.symbol}</Text></View>
                {onChangeNetwork && <Button title={t('buttons.change')} variant="secondary" size="compact" disabled={busy}
                  onPress={() => {
                    if (!screenActive.current || currentNetwork.current.network !== network || currentNetwork.current.open !== open || inFlight.current || closing.current) return;
                    const draft = Object.freeze({ kind: 'utxo' as const, recipient: address, amount, max, rbf });
                    leave(() => onChangeNetwork(draft));
                  }} />}
              </Card>
              {draftNotice && <Text accessibilityLiveRegion="polite" style={styles.muted}>{draftNotice}</Text>}
              <Card style={s.insetCard}>
                <Text style={styles.muted}>{t('blacklist.recipientDescription')}</Text>
                <View style={s.recipientField}>
                <IdleTextInput
                  accessibilityLabel={t('blacklist.recipientDescription')}
                  value={address}
                  onChangeText={(value) => { invalidateDraft(); setAddress(value); }}
                  editable={!busy}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={128}
                  style={s.recipientInput}
                  returnKeyType="done"
                  onSubmitEditing={() => Keyboard.dismiss()}
                />
                <IconButton label={t('mobile.smartSendViews.scanRecipientAddress')} icon="scan" disabled={busy || !send}
                  onPress={() => {
                    if (!screenActive.current || currentNetwork.current.network !== network || currentNetwork.current.open !== open || busy || !send || inFlight.current || closing.current) return;
                    const next = { network, open, revision: owner.current.revision, draft: draftRevision.current };
                    scannerOwner.current = next; setScanner(next);
                  }} />
                </View>
                <View style={s.amountRow}>
                  <Text style={styles.muted}>{t('mobile.smartSendViews.amountInSymbol', { symbol })}</Text>
                  {(!asset || maximumAmount !== undefined) && <Button
                    title={max ? t('mobile.sendAssetViews.utxo.enterAmount') : 'MAX'} variant="secondary" size="compact"
                    disabled={busy || !!asset && !assetMaximumAvailable}
                    onPress={() => {
                      invalidateDraft();
                      if (asset && !max) {
                        if (!assetMaximumAvailable || maximumAmount === undefined) return;
                        setAmount(maximumAmount);
                      }
                      setMax(!max);
                    }} />}
                </View>
                <Text style={s.available} numberOfLines={1} accessibilityLabel={availableLabel}>
                  {availableLabel}
                </Text>
                <IdleTextInput
                  accessibilityLabel={t('mobile.smartSendViews.amountInSymbol', { symbol })}
                  value={max && !asset ? t('send.max') : amount}
                  onChangeText={(value) => {
                    invalidateDraft();
                    setMax(false);
                    setAmount(normalizeDecimalInput(value, nativeI18n.resolvedLanguage ?? nativeI18n.language));
                  }}
                  editable={!busy}
                  keyboardType="decimal-pad"
                  autoComplete="off"
                  maxLength={40}
                  style={s.input}
                  returnKeyType="done"
                  onSubmitEditing={() => Keyboard.dismiss()}
                />
              </Card>
              {feeButton}
              <Button title={advanced ? t('mobile.sendAssetViews.evm.hideAdvancedOptions') : t('mobile.sendAssetViews.evm.advancedOptions')} variant="secondary" size="compact" icon={advanced ? 'chevron-up' : 'chevron-down'}
                disabled={busy} expanded={advanced} onPress={() => setAdvanced(!advanced)} />
              {advanced && <Card style={s.insetCard}>
                <Button title={asset ? `Z-DAG ${(rbf ? t('components.disabled') : t('components.enabled')).toLocaleLowerCase(nativeI18n.resolvedLanguage)}` : t('mobile.sendAssetViews.utxo.rbfStatus', { status: (rbf ? t('components.enabled') : t('components.disabled')).toLocaleLowerCase(nativeI18n.resolvedLanguage) })}
                  variant="secondary" size="compact" disabled={busy}
                  onPress={() => { invalidateDraft(); setRbf(!rbf); }} />
                <Text style={styles.muted}>{asset
                  ? t('mobile.sendAssetViews.utxo.enableZDAGForFasterAssetTransfersAvoidUsingItFor')
                  : t('mobile.sendAssetViews.utxo.replacebyfeeAllowsThisTransactionToBeReplacedWithAHigher')}</Text>
              </Card>}
            </>
          )}
        </Screen>
      </KeyboardAvoidingView>
      {review?.signsP2MRInputs && phase === 'confirming' && !leavePrompt &&
        <NativeP2MRSigningProgress onBack={close} />}
      {feeOpen && send && <NetworkFeeSheet key={`${network.id}:${accountLabel}`} mode="utxo" choice={feeChoice}
        requestedFeeRate={!!send.supportsCompactPayment && !asset && !replacement}
        load={signal => send.feeRecommendations(signal)} onClose={() => { if (screenActive.current) setFeeDialog(null); }}
        onApply={choice => {
          if (!screenActive.current || currentNetwork.current.network !== network || currentNetwork.current.open !== open) return;
          invalidateDraft(); setFeeSelection({ open, network, choice }); setFeeDialog(null);
        }} />}
      {ledgerPicker && ledgerPicker === ledgerConnection && <NativeLedgerConnectionModal
        controller={ledgerPicker}
        onClose={() => setLedgerPicker(null)}
        onFinished={() => {
          setLedgerPicker(null);
        }}
      />}
      {leavePrompt?.open === open && leavePrompt.replacement === replacement && <SubmissionLeavePrompt visible
        onStay={() => setLeavePrompt(null)}
        onLeave={() => {
          if (screenActive.current && confirmation.current === leavePrompt.attempt) {
            setLeavePrompt(null);
            leave(onBack);
          }
        }} />}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  card: { gap: 12 },
  insetCard: { gap: 12, padding: 16 },
  networkCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  networkText: { flex: 1, minWidth: 0, gap: 3 },
  networkName: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  available: { fontSize: 13, lineHeight: 19, color: colors.muted },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  recipientField: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingRight: 2 },
  recipientInput: { flex: 1, minWidth: 0, minHeight: 48, color: colors.text, padding: 12 },
  hero: { alignItems: 'center', gap: 8, paddingVertical: 4 },
  amount: { textAlign: 'center', fontSize: 28, fontWeight: '700' },
  address: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 22,
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    padding: 12,
  },
});
