import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import { nativeI18n, useNativeTranslation } from '../platform/localization';
import { HIDDEN_BALANCE, useBalancePrivacy } from '../platform/balancePrivacy';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Linking,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { Button, Card, colors, Header, IconButton, Notice, SegmentedControl, styles, Text } from '../ui';
import { formatBaseUnits } from '../core/amounts';
import { formatTokenUnits } from '../../../../source/shared/erc20';
import { EVM_TRANSACTION_HISTORY_SOURCE, isEvmHistoryFrame } from '../../../../source/shared/evmHistory';
import type { SmartAccountCancellationRequest } from '../../../../source/wallet/smartAccountCancellation';
import { activityRowDirection as direction, frameTokenSide, matchesActivityView, singleNativeTransfer, zeroOnlyActivity as zeroOnly } from '../activity/activityFiltering';
import { compactActivityAmountLabel } from '../activity/activityAmountLabel';
import { ActivityListRow, activityDate } from './ActivityListRow';
import { activityAssetIcon } from '../activity/assetIcon';
import { TransactionDetailLayout } from './TransactionDetailLayout';
import type { ShellLeafNavigation } from './RealAppShell';
import { activityRowKey, activityRowTimestamp, findActivityRow } from '../activity/nativeActivity';
import type {
  ActivityRow,
  NativeActivity,
  NativeActivitySnapshot,
} from '../activity/nativeActivity';
const t = nativeI18n.t.bind(nativeI18n);
function retryCancellation(row: ActivityRow | undefined) {
  if (!row) return undefined;
  const reference = row.local?.cancellationRetry;
  const operations = row.local?.smartAccount?.operations;
  const outer = row.retainedObservation;
  if (!reference || operations?.length !== 1 || row.checking || row.unavailable ||
      outer?.status !== 'mined' || outer.outcome !== 'reverted') return undefined;
  const operation = operations[0]!;
  const authorization = row.smartAuthorizations?.find(({ instruction }) =>
    instruction.operationHash === operation.operationHash && instruction.replacesOperationHash === reference.operationHash);
  const observation = authorization?.observation;
  return authorization && !authorization.checking && !authorization.unavailable &&
    observation?.kind === 'pending' && observation.currentNonce === operation.operationNonce ? reference : undefined;
}
const activityErrorKeys: Record<NonNullable<NativeActivitySnapshot['error']>, string> = {
  'load-incomplete': 'mobile.activityViews.nativeActivity.loadIncomplete',
  'feed-unavailable': 'mobile.activityViews.nativeActivity.feedUnavailable',
  'older-unavailable': 'mobile.activityViews.nativeActivity.olderUnavailable',
  'position-not-saved': 'mobile.activityViews.nativeActivity.positionNotSaved',
};
const activityCoverageKeys: Record<NativeActivitySnapshot['coverage'], string> = {
  'network-transfers': 'mobile.activityViews.nativeActivity.networkCoverage',
  'explorer-transfers': 'mobile.activityViews.nativeActivity.explorerCoverage',
  'discovery-unavailable': 'mobile.activityViews.nativeActivity.discoveryUnavailable',
};

// The controller admits observations only for its current account/network generation.
// Unknown or unavailable RPC results leave the existing indexed/local fallback intact.
const currentObservation = (row: ActivityRow) =>
  !row.unavailable &&
  (row.observation?.status === 'confirmed' ||
    row.observation?.status === 'reverted' ||
    row.observation?.status === 'pending')
    ? row.observation
    : undefined;
const statusTag = (row: ActivityRow): keyof typeof statusLabels => {
  if (row.frameDetailLimit !== undefined) {
    if (!row.frameDetailLimit) return 'unavailable';
    if (row.frameDetailLimit.status === 'confirmed') return 'frameConfirmed';
    return row.frameDetailLimit.status === 'reverted' ? 'frameReverted' : 'frameIncluded';
  }
  if (row.authorizationOnly) {
    if (row.checking) return 'checking';
    if (row.unavailable) return 'authorizationUnavailable';
    const observation = row.smartAuthorizations?.[0]?.observation;
    if (observation?.kind === 'observed') return observation.success ? 'confirmed' : 'reverted';
    if (observation?.kind === 'nonce-consumed') return 'nonceConsumed';
    return 'noTransactionRecorded';
  }
  // Smart receipt validation covers the inner operation. Its current result also
  // supersedes an indexed outer receipt or a previously inspected authorization.
  if (row.orphanedPlacement && row.retainedObservation?.status !== 'missing') return 'unconfirmed';
  if ((!row.unavailable || row.orphanedPlacement) && row.local?.smartAccount && row.retainedObservation) {
    const retained = row.retainedObservation;
    if (retained.status === 'mined') return retained.outcome;
    if (row.replacementStatus === 'replaced') return 'replaced';
    return BigInt(retained.latestNonce) > BigInt(row.local.nonce) ? 'nonceConsumed' : 'unconfirmed';
  }
  const observation = currentObservation(row);
  const linked = row.smartAuthorizations?.length === 1 && row.smartAuthorizations[0]?.observation;
  if (linked && linked.kind === 'observed' && linked.transactionHash === row.hash &&
      (!observation || observation.status === 'confirmed' && observation.block?.hash === linked.block.hash))
    return linked.success ? 'confirmed' : 'reverted';
  if (observation && observation.status !== 'pending')
    return observation.status === 'confirmed'
      ? 'confirmed'
      : 'reverted';
  if (!observation && !row.unavailable && row.retainedObservation?.status === 'mined')
    return row.retainedObservation.outcome === 'confirmed' ? 'confirmed' : 'reverted';
  if (row.replacementStatus === 'replaced') return 'replaced';
  if (observation) return 'pending';
  if (!row.unavailable && row.local && row.retainedObservation?.status === 'missing' &&
      BigInt(row.retainedObservation.latestNonce) > BigInt(row.local.nonce)) return 'nonceConsumed';
  return row.indexedStatus === 'confirmed'
    ? 'confirmed'
    : row.indexedStatus === 'failed'
    ? 'reverted'
    : row.indexedStatus === 'replaced'
    ? 'replaced'
    : row.indexedStatus === 'replacementPending'
    ? 'replacementPending'
    : row.indexedStatus === 'pending'
    ? 'pending'
    : !row.indexed && row.retainedObservation?.status === 'mined'
    ? row.retainedObservation.outcome === 'confirmed'
      ? 'confirmed'
      : 'reverted'
    : !row.unavailable && !row.indexed && row.retainedObservation?.status === 'missing'
    ? 'unconfirmed'
    : row.local?.phase === 'nonce-consumed'
    ? 'nonceConsumed'
    : row.local?.phase === 'confirmed'
    ? 'previouslyConfirmed'
    : row.local?.phase === 'reverted'
    ? 'previouslyReverted'
    : row.unavailable
    ? 'unavailable'
    : row.local
    ? 'unconfirmed'
    : row.checking
    ? 'checking'
    : 'indexed';
};
const statusLabels = {
  frameConfirmed: () => t('mobile.connections.transactionConfirmed'),
  frameReverted: () => t('mobile.activityViews.nativeActivity.frameReverted'),
  frameIncluded: () => t('mobile.activityViews.nativeActivity.frameIncluded'),
  confirmed: () => t('send.confirmed'),
  reverted: () => t('send.reverted'),
  pending: () => t('send.pending'),
  replaced: () => t('transactions.replaced'),
  replacementPending: () => t('transactions.replacementPending'),
  unconfirmed: () => t('mobile.activityViews.nativeActivity.submissionUnconfirmed'),
  nonceConsumed: () => t('mobile.activityViews.nativeActivity.nonceConsumedOutcomeUnavailable'),
  previouslyConfirmed: () => t('mobile.activityViews.nativeActivity.previouslyConfirmedByPali'),
  previouslyReverted: () => t('mobile.activityViews.nativeActivity.previouslyReverted'),
  checking: () => t('mobile.connections.psbt.checking'),
  indexed: () => t('mobile.activityViews.nativeActivity.indexedNotVerified'),
  unavailable: () => t('mobile.activityViews.nativeActivity.currentStatusUnavailable'),
  authorizationUnavailable: () => t('transactions.smartAuthorizations.statusUnavailable'),
  noTransactionRecorded: () => t('transactions.smartAuthorizations.noTransactionRecorded'),
};
const status = (row: ActivityRow, tag = statusTag(row)) =>
  tag === 'reverted' && currentObservation(row)?.partialFrame
    ? t('send.partiallyReverted')
    : statusLabels[tag]();
// The outer value and explorer hints cannot identify which calls survived.
function displayRow(row: ActivityRow): ActivityRow {
  // A placement alone says nothing about which transfers took effect.
  if (row.frameDetailLimit !== undefined)
    return { hash: row.hash, frameDetailLimit: row.frameDetailLimit, checking: false, unavailable: true };
  if (!row.observation?.partialFrame) return row;
  return { ...row, observation: currentObservation(row), indexed: undefined, indexedStatus: undefined, display: undefined };
}
function amount(row: ActivityRow, symbol: string): string {
  if (row.authorizationOnly) return t('transactions.smartAuthorizations.signedOperation');
  if (row.local?.collectibleTransfer) return t('mobile.activityViews.nativeActivity.collectibleTransfer');
  if (row.local?.contractInteraction && row.local.amountUnits === '0') return t('transactionDisplay.contractInteraction');
  if (row.display) {
    if (row.display.amountUnavailable) return `? ${row.display.displaySymbol}`;
    if (row.display.hasUnknownDecimals) return t('transactions.symbolTransfer', { symbol: row.display.displaySymbol });
    if (row.display.isNft && row.display.tokenId !== undefined)
      return `${row.display.nftQuantity ?? row.display.formattedValue} ${row.display.displaySymbol} #${row.display.tokenId}`;
    return `${row.display.formattedValue} ${row.display.displaySymbol}`;
  }
  if (row.indexed) return t('mobile.activityViews.nativeActivity.amountUnavailable');
  if (row.local)
    return row.local.token
      ? `${formatTokenUnits(row.local.amountUnits, row.local.token.decimals)} ${
          row.local.token.symbol
        }`
      : `${formatBaseUnits(row.local.amountUnits, 18)} ${symbol}`;
  if (!row.observation)
    return row.candidate?.tokenHint ? t('mobile.activityViews.nativeActivity.erc20Activity') : t('mobile.activityViews.nativeActivity.networkActivity');
  const payment = singleNativeTransfer(row);
  if (payment) return `${formatBaseUnits(payment.amountUnits, 18)} ${symbol}`;
  const events = row.observation.events;
  if (events.length) {
    const tokens = events.filter(event => event.contractAddress !== null).length;
    return [
      tokens < events.length && t('transactions.symbolTransfer', { symbol }),
      tokens > 0 && t('mobile.activityViews.nativeActivity.tokenTransferEvents', { count: tokens }),
    ].filter(Boolean).join(' + ');
  }
  if (row.observation.partialFrame) return t('mobile.activityViews.nativeActivity.networkActivity');
  return `${formatBaseUnits(row.observation.valueUnits, 18)} ${symbol}`;
}
const rowMonetaryAmount = (row: ActivityRow) => {
  if (row.local?.collectibleTransfer || row.local?.contractInteraction && row.local.amountUnits === '0') return false;
  if (row.display) return !row.display.amountUnavailable && !row.display.hasUnknownDecimals;
  return !row.indexed && (!!row.local || !!row.observation &&
    ((!row.observation.partialFrame && row.observation.events.length === 0) || !!singleNativeTransfer(row)));
};
function movementLabel(row: ActivityRow, flow: ReturnType<typeof direction>): string {
  if (flow === 'sent') return t('send.sent');
  if (flow === 'received') return t('send.received');
  // Mixed transfers belong to both filters. Neither leg has to be a self-transfer.
  const mixed = !row.local && !row.indexed && row.observation && row.observation.events.length > 1 &&
    row.observation.events.some(event => event.from !== event.to);
  return flow === 'self' && !mixed ? t('mobile.activityViews.nativeActivity.selfTransfer') : t('buttons.activity');
}
const rowDate = (row: ActivityRow) => activityDate(activityRowTimestamp(row) || undefined);
/** Shared list presentation for concrete-network and account-wide Activity. */
export function nativeActivityRowPresentation(sourceRow: ActivityRow, context: {
  accountAddress: string; nativeSymbol: string; networkName: string; hideBalances: boolean;
}) {
  const row = displayRow(sourceRow);
  const flow = direction(row, context.accountAddress);
  const fullAmount = amount(row, context.nativeSymbol);
  const tag = statusTag(row);
  const numeric = !!rowMonetaryAmount(row), state = status(row, tag);
  const date = rowDate(sourceRow);
  const tokenSide = frameTokenSide(row, context.accountAddress, flow);
  const movement = tokenSide
    ? `${movementLabel(row, flow)} ${context.nativeSymbol} · ${tokenSide === 'sent' ? t('send.sent') : t('send.received')} ${t('tokens.genericToken')}`
    : movementLabel(row, flow);
  const title = !numeric ? fullAmount : movement;
  const statusSummary = `${state}${!row.authorizationOnly && row.frameDetailLimit === undefined && row.unavailable && tag !== 'unavailable' ? ` · ${t('mobile.activityViews.nativeActivity.detailsUnavailable')}` : ''}`;
  return {
    date, direction: flow, status: state, statusSummary, fullAmount, numeric,
    title,
    subtitle: `${context.networkName} · ${statusSummary}`,
    amount: numeric && context.hideBalances ? HIDDEN_BALANCE : numeric ? compactActivityAmountLabel(`${/^[+−-]/.test(fullAmount) ? '' : flow === 'received' ? '+' : flow === 'sent' ? '-' : ''}${fullAmount}`.replace(/^−/, '-')) : '',
    label: row.authorizationOnly ? `${title}. ${state}. ${date.label} ${date.time}` :
      `${movement}. ${t('mobile.activityViews.nativeActivity.transactionLabel', { amount: context.hideBalances && numeric ? t('mobile.activityViews.nativeActivity.amountHidden') : fullAmount, status: state, date: date.label, time: date.time })}`,
  };
}
function fee(row: ActivityRow, symbol: string): { amount: string; payer?: string } {
  try {
    const observed = currentObservation(row);
    if (observed?.block && observed.frameFee) {
      const { units, asset, payer } = observed.frameFee;
      return { amount: `${formatBaseUnits(units, 18)} ${asset}`, payer };
    }
    const units = row.unavailable ? undefined : row.observation
      ? row.observation.block
        ? row.observation.feeUnits : undefined
      : row.retainedObservation?.status === 'mined'
        ? row.retainedObservation.feeUnits : undefined;
    if (units !== null && units !== undefined)
      return { amount: `${formatBaseUnits(units, 18)} ${symbol}` };
  } catch {
    // A malformed observation must not prevent navigation or hide other details.
  }
  return { amount: t('mobile.activityViews.nativeActivity.actualFeeNotVerified') };
}

function sender(row: ActivityRow, owner: string): string | null {
  if (!row.local && row.indexed?.nativeTransfers?.length) return row.display?.actualSender ?? null;
  return (
    singleNativeTransfer(row)?.from ?? row.local?.collectibleTransfer?.from ?? row.indexed?.from ?? row.observation?.from ?? (row.local ? owner : null)
  );
}
function recipient(row: ActivityRow): string | null {
  if (row.local?.collectibleTransfer) return row.local.collectibleTransfer.recipient;
  if (row.indexed) return row.display?.actualRecipient || null;
  return row.local?.recipient ?? singleNativeTransfer(row)?.to ?? row.observation?.to ?? null;
}

// Preserve every log in the receipt. Skip at most the one payment already shown
// by the detail header, even if two logs have identical addresses and amounts.
function detailTransfers(row: ActivityRow, owner: string) {
  const events = row.observation?.events ?? [];
  if (!events.length || singleNativeTransfer(row)) return [];
  if (row.display?.isErc20Transfer || row.display?.isNft || row.display?.amountUnavailable ||
      row.local?.token || row.local?.collectibleTransfer || !rowMonetaryAmount(row)) return events;
  const from = sender(row, owner)?.toLowerCase(), to = recipient(row)?.toLowerCase();
  const shown = events.findIndex(event => event.contractAddress === null &&
    event.from.toLowerCase() === from && event.to.toLowerCase() === to &&
    (row.display ? formatBaseUnits(event.amountUnits, 18).replace(/\.0$/, '') === row.display.formattedValue
      : event.amountUnits === row.local?.amountUnits));
  return shown < 0 ? events : events.filter((_, i) => i !== shown);
}

export type NativeActivityReviewAction = 'speed-up' | 'cancel' | 'cancel-saved';

export function NativeActivityScreen({
  frameHistory,
  controller,
  accountLabel,
  onBack,
  navigation,
  onCancelPending,
  onCancelSaved,
  onSpeedUpPending,
  onNavigateToReview,

  initialHash,
  onInitialTargetOpened,
  externallyConnected = false,
  detailOnly = false,
}: {
  controller: NativeActivity;
  frameHistory?: React.ReactNode;
  accountLabel: string;
  onBack(): void;
  navigation?: ShellLeafNavigation;
  onCancelPending?(hash: string, reference?: SmartAccountCancellationRequest): void;
  onCancelSaved?(hash: string): void;
  onSpeedUpPending?(hash: string): void;
  /** Navigation to a canonical selected-network review, never direct authorization. */
  onNavigateToReview?(action: NativeActivityReviewAction, hash: string, reference?: SmartAccountCancellationRequest): void;

  initialHash?: string;
  onInitialTargetOpened?(): void;
  externallyConnected?: boolean;
  detailOnly?: boolean;
}) {
  useNativeTranslation();
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot
  );
  useLayoutEffect(() => externallyConnected ? undefined : controller.connect(), [controller, externallyConnected]);
  return (
    <NativeActivityContent
      key={snapshot.scopeKey ?? 'locked'}
      frameHistory={frameHistory}
      controller={controller}
      snapshot={snapshot}
      accountLabel={accountLabel}
      onBack={onBack}
      navigation={navigation}
      onCancelPending={onCancelPending}
      onCancelSaved={onCancelSaved}
      onSpeedUpPending={onSpeedUpPending}
      onNavigateToReview={onNavigateToReview}

      initialHash={initialHash}
      onInitialTargetOpened={onInitialTargetOpened}
      detailOnly={detailOnly}
    />
  );
}
function NativeActivityContent({
  frameHistory,
  controller,
  snapshot,
  accountLabel,
  onBack,
  navigation,
  onCancelPending,
  onCancelSaved,
  onSpeedUpPending,
  onNavigateToReview,

  initialHash,
  onInitialTargetOpened,
  detailOnly,
}: {
  controller: NativeActivity;
  frameHistory?: React.ReactNode;
  snapshot: NativeActivitySnapshot;
  accountLabel: string;
  onBack(): void;
  navigation?: ShellLeafNavigation;
  onCancelPending?(hash: string, reference?: SmartAccountCancellationRequest): void;
  onCancelSaved?(hash: string): void;
  onSpeedUpPending?(hash: string): void;
  onNavigateToReview?(action: NativeActivityReviewAction, hash: string, reference?: SmartAccountCancellationRequest): void;

  initialHash?: string;
  onInitialTargetOpened?(): void;
  detailOnly?: boolean;
}) {
  useNativeTranslation();
  const { hidden: hideBalances } = useBalancePrivacy();
  const [selected, setSelected] = useState<string | null>(null);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const arrival = useRef<{ hash: string; opened: boolean; waitingForPage: boolean } | null>(null);
  const targetOwner = useRef({ hash: initialHash, opened: onInitialTargetOpened });
  useLayoutEffect(() => { targetOwner.current = { hash: initialHash, opened: onInitialTargetOpened }; }, [initialHash, onInitialTargetOpened]);
  const [copyAddress, setCopyAddress] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; failed?: boolean } | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const dialogOpen = optionsOpen || copyAddress !== null;
  const lifetime = useRef({ epoch: 0 });
  useEffect(() => {
    const target = initialHash;
    if (!target || snapshot.status === 'loading') { arrival.current = null; return; }
    if (snapshot.status !== 'ready' || !snapshot.scopeKey) return;
    const previous = arrival.current?.hash === target ? arrival.current : null;
    if (previous && (previous.opened || !previous.waitingForPage)) return;
    const attempt = previous ?? { hash: target, opened: false, waitingForPage: snapshot.loadingMore };
    arrival.current = attempt;
    const epoch = lifetime.current.epoch;
    const selectLoaded = () => {
      if (targetOwner.current.hash !== target || lifetime.current.epoch !== epoch || arrival.current !== attempt || attempt.opened) return false;
      const current = controller.getSnapshot();
      if (current.status !== 'ready' || current.scopeKey !== snapshot.scopeKey) return false;
      const row = findActivityRow(current.rows, target);
      if (row) {
        attempt.opened = true;
        setSelected(target);
        if (!row.authorizationOnly && row.frameDetailLimit === undefined) controller.inspect(row.hash);
        targetOwner.current.opened?.();
        return true;
      }
      return false;
    };
    if (selectLoaded()) return;
    attempt.waitingForPage = snapshot.loadingMore;
    if (!previous) void controller.loadTarget(target).then(selectLoaded).catch(() => undefined);
  }, [controller, initialHash, snapshot.scopeKey, snapshot.status, snapshot.loadingMore, snapshot.rows]);
  const list = useRef<FlatList<ActivityRow>>(null);
  const listBounds = useRef<React.ComponentRef<typeof View>>(null);
  const rowViews = useRef(new Map<string, React.ComponentRef<typeof View>>());
  const restored = useRef(false);
  const restoreAttempts = useRef(0);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstVisible = useRef<string | null>(null);
  const navigating = useRef(false);
  const navigateAfterSave = useRef<(() => void) | null>(null);
  const visibleItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { item: ActivityRow }[] }) => {
      firstVisible.current = viewableItems[0] ? activityRowKey(viewableItems[0].item) : null;
    },
    []
  );
  useLayoutEffect(() => {
    const local = lifetime.current;
    return () => {
      local.epoch++;
      navigateAfterSave.current = null;
      if (restoreTimer.current) clearTimeout(restoreTimer.current);
    };
  }, []);
  const owner = snapshot.accountAddress ?? '';
  // Keep unclassified rows visible in this single-network fallback view.
  const rows = snapshot.rows.filter(row => row.frameDetailLimit !== undefined || matchesActivityView(row, owner, snapshot.view, 'include'));
  const findRow = (predicate: (row: ActivityRow) => boolean) => snapshot.rows.find(predicate);
  const selectedRow = selected ? findActivityRow(snapshot.rows, selected) : undefined;
  const chosen = selectedRow && displayRow(selectedRow);
  const chosenKey = chosen && activityRowKey(chosen);
  const authorizationView = useRef({ key: chosenKey, abort: new AbortController() });
  const operation = chosen?.local?.smartAccount?.operations.length === 1
    ? chosen.local.smartAccount.operations[0] : undefined;
  const smartAuthorization = chosen?.authorizationOnly ? chosen.smartAuthorizations?.[0]
    : chosen?.smartAuthorizations?.find(value => value.instruction.operationHash === operation?.operationHash);
  const operationHash = smartAuthorization?.instruction.operationHash ?? (chosen?.mayHaveOlderAuthorization ? operation?.operationHash : undefined);
  const inspectAuthorization = useCallback(() => {
    if (!operationHash || AppState.currentState !== 'active') return;
    authorizationView.current.abort.abort();
    const view = { key: chosenKey, abort: new AbortController() };
    authorizationView.current = view;
    const guard = () => {
      if (authorizationView.current !== view || view.abort.signal.aborted || AppState.currentState !== 'active')
        throw Error('CANCELLED');
    };
    void controller.inspectSmartAuthorization(operationHash, guard, view.abort.signal);
  }, [chosenKey, controller, operationHash]);
  useLayoutEffect(() => {
    if (!operationHash) return;
    inspectAuthorization();
    const listener = AppState.addEventListener?.('change', next => {
      authorizationView.current.abort.abort();
      if (next === 'active') inspectAuthorization();
    });
    return () => { authorizationView.current.abort.abort(); listener?.remove(); };
  }, [inspectAuthorization, operationHash]);
  const refreshingDetail = !!selected && snapshot.status === 'loading';
  const collectible = chosen?.local?.collectibleTransfer;
  const indexedCollectible = !collectible && chosen?.display?.isNft ? chosen.display : undefined;
  const chosenObservation = chosen ? currentObservation(chosen) : undefined;
  const chosenFee = chosen && chosen.frameDetailLimit === undefined ? fee(chosen, snapshot.nativeSymbol ?? 'ETH') : undefined;
  const explorerUrl = snapshot.explorerUrl;
  const openExplorer = explorerUrl && chosen ? () => {
    void Linking.openURL(`${explorerUrl.replace(/\/$/, '')}/tx/${chosen.hash}`).catch(() =>
      setFeedback({ message: t('mobile.activityViews.nativeActivity.couldNotOpenTheExplorer'), failed: true }));
  } : undefined;
  const feePayer = chosenFee?.payer ?? chosen?.local?.smartAccount?.payer;
  const replacement = findRow((row) => row.local?.originalHash === chosen?.hash &&
    (row.local?.operation === 'cancel' || row.local?.operation === 'speed-up'));
  const original = chosen?.local?.originalHash && findRow((row) => !row.authorizationOnly && row.hash === chosen.local!.originalHash);
  // A Smart account can use different outer fee payers. Only their own nonce
  // group conflicts; a cancellation of any speed-up descendant still blocks it.
  const replacementBlocksReview = chosen?.local && !!findRow(({ local }) =>
    local?.chainId === chosen.local!.chainId && local.nonce === chosen.local!.nonce &&
    (local.smartAccount?.payer ?? local.address).toLowerCase() ===
      (chosen.local!.smartAccount?.payer ?? chosen.local!.address).toLowerCase() &&
    (local.operation === 'cancel' || (local.originalHash === chosen.hash &&
      local.operation === 'speed-up' && local.phase !== 'signed' && local.phase !== 'attempted'))
  );
  const knownPending = chosenObservation?.status === 'pending' ? chosenObservation : undefined;
  const canReplace = chosen?.replacementStatus !== 'replaced' && chosen?.local && chosen.local.operation !== 'cancel' && !replacementBlocksReview &&
    (chosen.local.transactionType === 0 || chosen.local.transactionType === 2) &&
    knownPending?.from.toLowerCase() === (chosen.local.smartAccount?.payer ?? owner).toLowerCase() &&
    knownPending.nonce === String(chosen.local.nonce);
  const canCancelSaved = chosen?.replacementStatus !== 'replaced' && chosen?.local && !chosen.checking && !chosenObservation &&
    !chosen.local.cancellationUnavailable &&
    chosen.local.operation !== 'cancel' && !replacementBlocksReview &&
    (chosen.local.transactionType === 0 || chosen.local.transactionType === 2) &&
    ['signed', 'attempted', 'submitted'].includes(chosen.local.phase) &&
    chosen.retainedObservation?.status === 'missing' &&
    chosen.retainedObservation.latestNonce === String(chosen.local.nonce);
  const canSpeedUpRetained = (chosen?.local?.unsignedSpeedUp || chosen?.local?.retainedSmartSpeedUp) && chosen.replacementStatus !== 'replaced' &&
    !chosen.checking && !chosenObservation && !replacementBlocksReview &&
    chosen.retainedObservation?.status === 'missing' &&
    BigInt(chosen.retainedObservation.latestNonce) <= BigInt(chosen.local.nonce);
  const reviewAction = (action: NativeActivityReviewAction, direct: ((hash: string) => void) | undefined) => {
    if (!chosen?.local || (chosen.local.unsignedSpeedUp && action === 'cancel-saved')) return undefined;
    if (chosen.local.smartAccount && ['speed-up', 'cancel', 'cancel-saved'].includes(action))
      return direct ?? (onNavigateToReview ? (hash: string) => onNavigateToReview(action, hash) : undefined);
    if (!chosen.local.inspectionOnly) return direct;
    if (chosen.local.reviewNavigation && onNavigateToReview) return (hash: string) => onNavigateToReview(action, hash);
    return chosen.local.unsignedSpeedUp ? direct : undefined;
  };
  const speedUp = (chosen?.local?.inspectionOnly ? chosen.local.reviewNavigation?.speedUp : chosen?.local?.speedUpEligible)
    ? reviewAction('speed-up', onSpeedUpPending) : undefined;
  const cancelPending = reviewAction('cancel', onCancelPending);
  const cancelSaved = reviewAction('cancel-saved', onCancelSaved);
  const cancelAuthorization = onCancelPending ?? (onNavigateToReview
    ? (key: string, reference: SmartAccountCancellationRequest) => onNavigateToReview('cancel', key, reference)
    : undefined);
  const retryReference = snapshot.status === 'ready' && retryCancellation(chosen);
  // An outer receipt/nonce does not revoke its independently usable inner proof.
  const canCancelSmartInstruction = snapshot.status === 'ready' && chosen?.local?.smartAccount && !chosen.checking &&
    !chosen.local.cancellationUnavailable && !chosen.local.smartAccount.cancellation &&
    chosen.local.operation !== 'cancel' && !!operation && !chosen.mayHaveOlderAuthorization &&
    !smartAuthorization?.unavailable && !smartAuthorization?.instruction.replacesOperationHash &&
    (!smartAuthorization?.observation || smartAuthorization.observation.kind === 'pending');
  const retained = chosen?.retainedObservation;
  const chosenRecipient = chosen && recipient(chosen);
  const recipientLabel = chosenRecipient ?? (
    !isEvmHistoryFrame(chosen?.indexed) &&
    (chosen?.indexed?.to === null || chosen?.indexed?.to === '' || chosen?.local?.recipient === null)
      ? t('transactions.replay.creation')
      : t('mobile.activityViews.nativeActivity.notAvailable')
  );
  const chosenBlock = chosenObservation
    ? chosenObservation.block?.number
    : retained
    ? retained.status === 'mined' ? retained.block.number : undefined
    : chosen?.indexed?.blockNumber || chosen?.observation?.block?.number;
  const hiddenCount = snapshot.rows.filter((row) => zeroOnly(row)).length;
  const savePosition = async (): Promise<void> => {
    if (detailOnly) return;
    const first =
      rows.find((row) => activityRowKey(row) === firstVisible.current) ?? rows[0];
    if (!first || first.authorizationOnly ||
        first.indexed?.historySource === EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending) {
      await controller.setView({ anchor: null, offset: 0 });
      return;
    }
    const captured = lifetime.current.epoch;
    const row = rowViews.current.get(first.hash),
      bounds = listBounds.current;
    if (!row || !bounds) return;
    const position = await new Promise<{
      anchor: string;
      offset: number;
    } | null>((resolve) => {
      // Native layout callbacks are asynchronous. Keep the screen mounted until
      // they finish, but a missing callback must not trap Back navigation.
      const timeout = setTimeout(() => resolve(null), 250);
      bounds.measureInWindow((_x, top) =>
        row.measureInWindow((_rx, y) => {
          clearTimeout(timeout);
          resolve(
            lifetime.current.epoch === captured
              ? {
                  anchor: first.hash,
                  offset: Math.max(0, Math.min(top - y, 10000)),
                }
              : null
          );
        })
      );
    });
    if (position && lifetime.current.epoch === captured)
      await controller.setView(position);
  };
  const afterPositionSaved = async (navigate: () => void): Promise<void> => {
    navigateAfterSave.current = navigate;
    if (navigating.current) return;
    navigating.current = true;
    const captured = lifetime.current.epoch;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // A slow public view-state write must not trap navigation. Its existing
      // context guard still rejects stale completion after this screen leaves.
      await Promise.race([
        savePosition(),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 1000);
        }),
      ]);
      const latest = navigateAfterSave.current;
      navigateAfterSave.current = null;
      if (lifetime.current.epoch === captured) latest?.();
    } finally {
      if (timeout) clearTimeout(timeout);
      navigating.current = false;
    }
  };
  const close = () => {
    if (optionsOpen) { setOptionsOpen(false); return; }
    if (copyAddress !== null) { if (!copying) setCopyAddress(null); return; }
    setDetailsFor(null);
    authorizationView.current.abort.abort();
    if (detailOnly) { onBack(); return; }
    if (selected) setSelected(null);
    else {
      void afterPositionSaved(onBack);
    }
  };
  useLayoutEffect(() =>
    navigation?.registerBack(() => {
      close();
      return true;
    })
  );
  useLayoutEffect(() =>
    navigation?.registerLeave((navigate) => {
      void afterPositionSaved(navigate);
    })
  );
  useLayoutEffect(() => {
    navigation?.setImmersive(!!detailOnly || !!selected || dialogOpen);
    return () => navigation?.setImmersive(false);
  }, [navigation, selected, dialogOpen, detailOnly]);
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => listener.remove();
  });
  const restorePosition = () => {
    if (!snapshot.view.anchor || !rows.length || restoreAttempts.current >= 3)
      return;
    const index = rows.findIndex((row) => !row.authorizationOnly && row.hash === snapshot.view.anchor);
    if (index < 0) {
      restored.current = true;
      setFeedback(
        { message: t('mobile.activityViews.nativeActivity.yourSavedPositionIsOutsideTheCachedHistoryShowing') }
      );
      return;
    }
    restoreAttempts.current++;
    list.current?.scrollToIndex({
      index,
      animated: false,
      viewPosition: 0,
      viewOffset: -snapshot.view.offset,
    });
  };
  const copy = async () => {
    const address = copyAddress;
    if (!address || copying) return;
    const captured = lifetime.current.epoch;
    setCopying(true);
    setFeedback(null);
    try {
      if ((await Clipboard.setStringAsync(address)) === false)
        throw new Error('COPY_FAILED');
      if (captured === lifetime.current.epoch) {
        setCopyAddress(null);
        setFeedback({ message: t('mobile.activityViews.nativeActivity.addressCopiedVerifyItAgainBeforeSendingFunds') });
      }
    } catch {
      if (captured === lifetime.current.epoch)
        setFeedback({ message: t('mobile.activityViews.nativeActivity.couldNotCopyTheAddressTryAgain'), failed: true });
    } finally {
      if (captured === lifetime.current.epoch) setCopying(false);
    }
  };
  return (
    <SafeAreaView
      edges={
        navigation && !selected && !dialogOpen ? ['top'] : ['top', 'bottom']
      }
      style={s.root}
    >
      <View style={s.activityContent} testID="activity-underlay" pointerEvents={dialogOpen ? 'none' : 'auto'}
        accessibilityElementsHidden={dialogOpen} aria-hidden={dialogOpen} importantForAccessibility={dialogOpen ? 'no-hide-descendants' : 'auto'}>
      <View style={s.header}>
        <Header
          title={chosen?.authorizationOnly ? t('send.details') : chosen || detailOnly || refreshingDetail
            ? t('mobile.activityViews.nativeActivity.transactionDetails') : t('buttons.activity')}
          subtitle={`${accountLabel}${
            snapshot.networkName ? ` · ${snapshot.networkName}` : ''
          }`}
          onBack={detailOnly || !navigation || chosen || copyAddress ? close : undefined}
          right={!chosen && !detailOnly ? <View style={s.toolbar}>
            <IconButton label={t('mobile.activityViews.nativeActivity.refreshActivity')} icon="refresh"
              disabled={snapshot.status === 'loading' || snapshot.loadingMore}
              onPress={() => {
                restored.current = false;
                void controller.refresh();
              }} />
            <IconButton label={t('mobile.activityViews.nativeActivity.activityOptions')} icon="settings"
              selected={optionsOpen} onPress={() => setOptionsOpen(true)} />
          </View> : undefined}
        />
        {!chosen && !detailOnly && !refreshingDetail && frameHistory}
      </View>
      <View ref={listBounds} style={[s.list, (chosen || detailOnly || refreshingDetail) && s.hidden]}>
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={activityRowKey}
          contentContainerStyle={s.content}
          onViewableItemsChanged={visibleItemsChanged}
          onMomentumScrollEnd={savePosition}
          onContentSizeChange={() => {
            if (!restored.current && rows.length) {
              restored.current = true;
              restorePosition();
            }
          }}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            list.current?.scrollToOffset({
              offset: index * averageItemLength,
              animated: false,
            });
            restoreTimer.current = setTimeout(restorePosition, 100);
          }}
          ListHeaderComponent={
            <View style={s.section}>
              <SegmentedControl label={t('mobile.activityViews.nativeActivity.activityFilter')} value={snapshot.view.filter}
                options={[{ value: 'all', label: t('mobile.activityViews.nativeActivity.all') }, { value: 'sent', label: t('send.sent') }, { value: 'received', label: t('send.received') }]}
                onChange={(filter) => {
                  controller.setView({ filter, anchor: null, offset: 0 });
                  list.current?.scrollToOffset({ offset: 0 });
                }} />
              <Text style={s.caption}>{t('mobile.activityViews.nativeActivity.recentActivity')}</Text>
              {!!snapshot.error && <Notice title={t('mobile.activityViews.nativeActivity.someActivityIsUnavailable')} body={t(activityErrorKeys[snapshot.error])} tone="amber" />}
              {snapshot.status === 'loading' && (
                <ActivityIndicator
                  accessibilityLabel={t('mobile.activityViews.nativeActivity.loadingActivity')}
                  color={colors.pink}
                />
              )}
            </View>
          }
          renderItem={({ item, index }) => {
            const date = rowDate(item), first = index === 0 || rowDate(rows[index - 1]!).key !== date.key;
            const last = index === rows.length - 1 || rowDate(rows[index + 1]!).key !== date.key;
            const display = nativeActivityRowPresentation(item, { accountAddress: owner, nativeSymbol: snapshot.nativeSymbol ?? 'ETH',
              networkName: snapshot.networkName ?? snapshot.nativeSymbol ?? t('transactions.replay.network'), hideBalances });
            const key = activityRowKey(item);
            return <ActivityListRow
              rowRef={(node) => {
                if (node) rowViews.current.set(key, node);
                else rowViews.current.delete(key);
              }}
              testID={`activity-row-${key}`} direction={display.direction}
              asset={item.frameDetailLimit === undefined ? activityAssetIcon(item, snapshot.chainId, snapshot.registrationHash) : undefined} registrationHash={snapshot.registrationHash ?? undefined} assetSymbol={item.display?.displaySymbol ?? item.local?.token?.symbol}
              first={first} last={last} heading={first ? date.label : undefined}
              title={display.title}
              subtitle={display.subtitle}
              amount={display.amount}
              time={date.time}
              label={display.label}
              onPress={() => {
                if (initialHash && targetOwner.current.hash === initialHash &&
                    (arrival.current?.hash !== initialHash || !arrival.current.opened)) {
                  arrival.current = { hash: initialHash, opened: true, waitingForPage: false };
                  targetOwner.current.opened?.();
                }
                return afterPositionSaved(() => {
                  setFeedback(null);
                  setSelected(key);
                  if (!item.authorizationOnly && item.frameDetailLimit === undefined) controller.inspect(item.hash);
                });
              }}
            />;
          }}
          ListEmptyComponent={
            snapshot.status !== 'loading' && !snapshot.error && !snapshot.loadingMore ? (
              snapshot.status === 'unavailable' ? <Notice
                title={t('mobile.activity.unavailableTitle')}
                body={t('mobile.activityViews.nativeActivity.refreshToTryAgain')}
              /> : <View style={s.empty}><Text style={s.emptyTitle}>{t('mobile.activityViews.nativeActivity.noActivityToShow')}</Text><Text style={s.caption}>{t('mobile.activityViews.nativeActivity.refreshOrChooseAnotherFilter')}</Text></View>
            ) : undefined
          }
          ListFooterComponent={
            <View style={s.section}>
              {snapshot.hasMore && (snapshot.loadingMore ? <View style={s.loadingMore}><ActivityIndicator color={colors.blue} /><Text style={s.caption}>{t(rows.length ? 'mobile.activityViews.nativeActivity.loadingOlderActivity' : 'mobile.activityViews.nativeActivity.loadingActivity')}</Text></View> : (
                <Button
                  title={
                    snapshot.error || snapshot.status === 'unavailable'
                      ? t('mobile.activityViews.allNetworksActivity.retryActivity')
                      : t('mobile.activityViews.nativeActivity.loadOlderActivity')
                  }
                  variant="secondary"
                  size="compact"
                  disabled={snapshot.loadingMore}
                  onPress={() => controller.loadMore()}
                />
              ))}
              {typeof __DEV__ !== 'undefined' && __DEV__ && <Text style={s.build}>{t('mobile.common.development')}</Text>}
            </View>
          }
        />
      </View>
      {(detailOnly || refreshingDetail) && !chosen && <View style={[s.section, s.content]}>
        <ActivityIndicator accessibilityLabel={t('mobile.activityViews.nativeActivity.loadingTransactionDetails')} color={colors.pink} />
        <Text style={styles.muted}>{t('mobile.activityViews.nativeActivity.loadingTransactionDetails2')}</Text>
      </View>}
      {chosen?.authorizationOnly && smartAuthorization && operationHash && (
        <ScrollView key={chosenKey} contentContainerStyle={[s.content, s.detailContent]}>
          <TransactionDetailLayout
            amount={amount(chosen, snapshot.nativeSymbol ?? 'ETH')}
            status={status(chosen)}
            tone={smartAuthorization.unavailable || smartAuthorization.observation?.kind !== 'observed' ? 'unknown'
              : smartAuthorization.observation.success ? 'confirmed' : 'failed'}
            rows={[
              { label: t('transactions.replay.network'), value: snapshot.networkName ?? snapshot.nativeSymbol ?? t('transactions.replay.network') },
              { label: t('transactions.smartAuthorizations.operationHash'), value: operationHash },
            ]}
          />
          <Button title={t('transactions.utxoReplacement.checkStatus')} variant="secondary" disabled={smartAuthorization.checking} onPress={inspectAuthorization} />
          {cancelAuthorization && snapshot.status === 'ready' && !smartAuthorization.checking && !smartAuthorization.unavailable &&
            smartAuthorization.observation?.kind === 'pending' && (
              <Button title={t('buttons.cancel')} variant="secondary" onPress={() => {
                const view = authorizationView.current;
                const current = controller.getSnapshot();
                const live = current.rows.find(row => row.authorizationOnly && row.hash === operationHash)?.smartAuthorizations?.[0];
                if (!chosenKey || view.key !== chosenKey || view.abort.signal.aborted || AppState.currentState !== 'active' ||
                    current.status !== 'ready' || live !== smartAuthorization) return;
                view.abort.abort();
                cancelAuthorization(chosenKey, { originalHash: operationHash });
              }} />
            )}
        </ScrollView>
      )}
      {chosen && chosen.frameDetailLimit !== undefined && (
        <ScrollView key={chosen.hash} contentContainerStyle={[s.content, s.detailContent]}>
          <TransactionDetailLayout
            amount={t('mobile.activityViews.nativeActivity.networkActivity')}
            status={status(chosen)}
            tone="unknown"
            rows={[{ label: t('send.transactionId'), value: chosen.hash, showFullValue: true }]}
            onExplorer={openExplorer}
          />
          <Text style={styles.muted}>{t('mobile.activityViews.nativeActivity.frameDetailsTooLarge')}</Text>
          {feedback?.failed && <Text accessibilityLiveRegion="polite" style={styles.errorText}>{feedback.message}</Text>}
        </ScrollView>
      )}
      {chosen && chosenFee && !chosen.authorizationOnly && (
        <ScrollView key={chosen.hash} contentContainerStyle={[s.content, s.detailContent]}>
          <TransactionDetailLayout
            asset={activityAssetIcon(chosen, snapshot.chainId, snapshot.registrationHash)} registrationHash={snapshot.registrationHash ?? undefined} assetSymbol={chosen.display?.displaySymbol ?? chosen.local?.token?.symbol}
            amount={`${rowMonetaryAmount(chosen) ? direction(chosen, owner) === 'sent' ? '-' : direction(chosen, owner) === 'received' ? '+' : '' : ''}${amount(chosen, snapshot.nativeSymbol ?? 'ETH')}`}
            direction={movementLabel(chosen, direction(chosen, owner))}
            status={status(chosen)}
            tone={(() => { const tag = statusTag(chosen); return tag === 'confirmed' ? 'confirmed' : tag === 'reverted' ? 'failed' : tag === 'pending' || tag === 'replacementPending' ? 'pending' : 'unknown'; })()}
            rows={[
              { label: t('transactions.replay.network'), value: snapshot.networkName ?? snapshot.nativeSymbol ?? t('transactions.replay.network') },
              { label: t('mobile.activityViews.nativeActivity.date'), value: `${rowDate(chosen).label}${rowDate(chosen).time ? `, ${rowDate(chosen).time}` : ''}` },
              ...(indexedCollectible ? [
                ...(indexedCollectible.tokenId !== undefined ? [{ label: t('send.tokenId'), value: indexedCollectible.tokenId }] : []),
                { label: t('mobile.activityViews.nativeActivity.quantity'), value: indexedCollectible.nftQuantity ?? indexedCollectible.formattedValue },
              ] : []),
              { label: t('send.from'), value: sender(chosen, owner) ?? t('mobile.activityViews.nativeActivity.notAvailable'), actionLabel: t('mobile.activityViews.nativeActivity.copySenderAddress'),
                ...(sender(chosen, owner) ? { onPress: () => setCopyAddress(sender(chosen, owner)) } : {}) },
              { label: t('send.to'), value: recipientLabel,
                actionLabel: t('mobile.activityViews.nativeActivity.copyRecipientAddress'), ...(chosenRecipient ? { onPress: () => setCopyAddress(chosenRecipient) } : {}) },
              { label: t('send.networkFee'), value: chosenFee.amount },
              ...(chosen.display?.nftTransfers?.map(item => ({
                label: `${chosen.display!.displaySymbol} #${item.tokenId}`,
                value: hideBalances ? HIDDEN_BALANCE : item.quantity,
              })) ?? []),
              ...(feePayer ? [{ label: t('transactions.feePayer'), value: feePayer,
                actionLabel: t('transactions.copyAddress'), onPress: () => setCopyAddress(feePayer) }] : []),
              { label: t('send.transactionId'), value: chosen.hash },
            ]}
            onExplorer={openExplorer}
          />
          <Button title={t('send.details')} icon={detailsFor === chosen.hash ? 'chevron-up' : 'chevron-down'} variant="quiet" size="compact" expanded={detailsFor === chosen.hash}
            onPress={() => setDetailsFor(detailsFor === chosen.hash ? null : chosen.hash)} />
          {detailsFor === chosen.hash && <>
          <Text selectable style={s.full}>{amount(chosen, snapshot.nativeSymbol ?? 'ETH')}</Text>
          {chosen.local?.token && !chosen.indexed && (
            <Notice
              title={t('mobile.activityViews.nativeActivity.amountApprovedInPali')}
              body={t('mobile.activityViews.nativeActivity.thisIsTheSavedTransferIntentTokenFeesAnd')}
            />
          )}
          <Card style={s.detail}>
            <Text style={s.label}>{t('transactions.replay.hash')}</Text>
            <Text selectable style={s.full}>
              {chosen.hash}
            </Text>
            <Text style={s.label}>{t('send.from')}</Text>
            <Text style={s.full}>
              {sender(chosen, owner) ?? t('mobile.activityViews.nativeActivity.notAvailable')}
            </Text>
            <Text style={s.label}>
              {collectible
                ? t('mobile.activityViews.nativeActivity.signedRecipient')
                : chosen.local?.token && !chosen.indexed
                ? t('mobile.activityViews.nativeActivity.approvedTokenRecipient')
                : 'TO'}
            </Text>
            <Text style={s.full}>{recipientLabel}</Text>
            {chosen.local?.token && (
              <>
                <Text style={s.label}>{t('assetTransfer.contract')}</Text>
                <Text style={s.full}>{chosen.local.token.contractAddress}</Text>
              </>
            )}
            <Text style={s.label}>{t('send.networkFee')}</Text>
            <Text>{chosenFee.amount}</Text>
            {chosenFee.payer && <>
              <Text style={s.label}>{t('transactions.feePayer')}</Text>
              <Text selectable style={s.full}>{chosenFee.payer}</Text>
            </>}
            {chosenBlock !== undefined && (
              <>
                <Text style={s.label}>{t('send.block')}</Text>
                <Text>{chosenBlock}</Text>
              </>
            )}
          </Card>
          {collectible && (
            <Card style={s.detail}>
              <Text style={s.label}>{t('mobile.activityViews.nativeActivity.signedCollectibleTransfer')}</Text>
              <Text>{collectible.tokenStandard}</Text>
              <Text style={s.label}>{t('send.tokenId')}</Text>
              <Text selectable style={s.full}>
                {collectible.tokenId}
              </Text>
              <Text style={s.label}>{t('mobile.activityViews.nativeActivity.quantity')}</Text>
              <Text selectable style={s.full}>
                {collectible.amountUnits}
              </Text>
              <Text style={s.label}>{t('assetTransfer.contract')}</Text>
              <Text selectable style={s.full}>
                {collectible.contractAddress}
              </Text>
            </Card>
          )}
          {chosen.indexed?.tokenTransfer && (
            <Card style={s.detail}>
              <Text style={s.label}>{t('mobile.activityViews.nativeActivity.indexedTokenTransfer')}</Text>
              <Text style={s.full}>
                {typeof chosen.indexed.tokenTransfer.contractAddress ===
                'string'
                  ? chosen.indexed.tokenTransfer.contractAddress
                  : t('settings.unavailable')}
              </Text>
              <Text>
                {t('mobile.activityViews.nativeActivity.rawTokenUnits', { amount: chosen.display?.amountUnavailable || !['string', 'number', 'bigint'].includes(typeof chosen.indexed.tokenTransfer.value) ? t('settings.unavailable') : String(chosen.indexed.tokenTransfer.value) })}
              </Text>
            </Card>
          )}
          {detailTransfers(chosen, owner).map((event) => (
            <Card key={event.id} style={s.detail}>
              {event.contractAddress === null ? <>
                <Text style={s.label}>{t('transactions.symbolTransfer', { symbol: snapshot.nativeSymbol })} · #{event.logIndex}</Text>
                <Text style={s.full}>{formatBaseUnits(event.amountUnits, 18)} {snapshot.nativeSymbol}</Text>
              </> : <>
                <Text style={s.label}>
                  {t('mobile.activityViews.nativeActivity.erc20TransferLog', { index: event.logIndex })}
                </Text>
                <Text style={s.full}>{event.contractAddress}</Text>
                <Text>{t('mobile.activityViews.nativeActivity.rawTokenUnits', { amount: event.amountUnits })}</Text>
              </>}
              <Text style={s.label}>{t('send.from')}</Text>
              <Text style={s.full}>{event.from}</Text>
              <Button icon="copy"
                title={t('mobile.activityViews.nativeActivity.copyEventSender')}
                variant="secondary"
                onPress={() => setCopyAddress(event.from)}
              />
              <Text style={s.label}>{t('send.to')}</Text>
              <Text style={s.full}>{event.to}</Text>
              <Button icon="copy"
                title={t('mobile.activityViews.nativeActivity.copyEventRecipient')}
                variant="secondary"
                onPress={() => setCopyAddress(event.to)}
              />
            </Card>
          ))}
          <Notice
            title={t('mobile.activityViews.nativeActivity.checkAddressesIndependently')}
            body={t('mobile.activityViews.nativeActivity.incomingActivityAndTokenMetadataCanBeCreatedBy')}
            tone="amber"
          />
          </>}
          <Button
            title={t('mobile.activityViews.nativeActivity.checkTransactionAgain')}
            variant="secondary"
            onPress={() => { controller.inspect(chosen.hash); inspectAuthorization(); }}
          />
          {original && <Button icon="arrow-left" title={t('mobile.activityViews.nativeActivity.viewOriginalTransaction')} variant="secondary" onPress={() => { setSelected(original.hash); controller.inspect(original.hash); }} />}
          {replacement && <Button title={replacement.local?.operation === 'cancel' ? t('mobile.activityViews.nativeActivity.viewCancellationAttempt') : t('mobile.activityViews.nativeActivity.viewSpeedUpAttempt')} variant="secondary" onPress={() => { setSelected(replacement.hash); controller.inspect(replacement.hash); }} />}
          {(canReplace || canSpeedUpRetained) && speedUp && (
            <Button title={t('header.speedUp')} variant="secondary" onPress={() => void afterPositionSaved(() => speedUp(chosen.hash))} />
          )}
          {canCancelSmartInstruction && cancelPending && (
            <Button title={t('transactions.smartAuthorizations.cancelInstruction')} variant="secondary" disabled={smartAuthorization?.checking}
              onPress={() => {
                const view = authorizationView.current;
                void afterPositionSaved(() => {
                  const current = controller.getSnapshot();
                  const row = current.rows.find(value => !value.authorizationOnly && value.hash === chosen.hash);
                  if (current.status !== 'ready' || !row || row.mayHaveOlderAuthorization) return;
                  if (operationHash) {
                    if (view.key !== chosen.hash || authorizationView.current !== view || view.abort.signal.aborted || AppState.currentState !== 'active') return;
                    const live = row.smartAuthorizations?.find(value => value.instruction.operationHash === operationHash);
                    if (!live || live.checking || live.unavailable || live.observation && live.observation.kind !== 'pending') return;
                    view.abort.abort();
                  } else if (row.smartAuthorizations?.some(value => value.instruction.operationHash === operation?.operationHash)) return;
                  cancelPending(chosen.hash);
                });
              }} />
          )}
          {retryReference && cancelAuthorization && (
            <Button title={t('transactions.retrySmartAccountCancellation')} variant="secondary" onPress={() => {
              const view = authorizationView.current;
              void afterPositionSaved(() => {
                const current = controller.getSnapshot();
                if (current.status !== 'ready' || view.key !== chosen.hash || authorizationView.current !== view ||
                    view.abort.signal.aborted || AppState.currentState !== 'active' ||
                    retryCancellation(findActivityRow(current.rows, chosen.hash)) !== retryReference) return;
                view.abort.abort();
                cancelAuthorization(chosen.hash, retryReference);
              });
            }} />
          )}
          {canReplace && !chosen.local?.smartAccount && (!chosen.local?.cancellationUnavailable || chosen.local.unsignedSpeedUp) && cancelPending && (
            <Button title={t('mobile.activityViews.nativeActivity.cancelPendingTransaction')} variant="secondary" onPress={() => void afterPositionSaved(() => cancelPending(chosen.hash))} />
          )}
          {canCancelSaved && !chosen.local?.smartAccount && cancelSaved && (
            <Button title={t('mobile.activityViews.nativeActivity.cancelSavedTransaction')} variant="secondary" onPress={() => void afterPositionSaved(() => cancelSaved(chosen.hash))} />
          )}
          {!!feedback && (
            <Text accessibilityLiveRegion="polite" style={feedback.failed ? styles.errorText : styles.muted}>
              {feedback.message}
            </Text>
          )}
        </ScrollView>
      )}
      </View>
      {optionsOpen && <SafeAreaView style={s.modal} role="dialog" accessibilityLabel={t('mobile.activityViews.nativeActivity.activityOptions')} accessibilityViewIsModal>
          <ScrollView contentContainerStyle={s.modalContent}>
            <Card style={s.confirm}>
              <Header title={t('mobile.activityViews.nativeActivity.activityOptions')} right={<IconButton label={t('mobile.activityViews.nativeActivity.closeActivityOptions')} icon="close" onPress={() => setOptionsOpen(false)} />} />
              <Text style={styles.muted}>{t(activityCoverageKeys[snapshot.coverage])}</Text>
              {snapshot.truncated && <Notice title={t('mobile.activityViews.nativeActivity.activityHistoryIsLimited')} body={t('mobile.activityViews.nativeActivity.olderRecordsMayBeOmittedTheExplorerMayHave')} />}
              {hiddenCount > 0 && <Text style={styles.muted}>{t('mobile.activityViews.nativeActivity.hiddenZeroTransactions', { count: hiddenCount })}</Text>}
              <Button title={snapshot.view.showZero ? t('mobile.activityViews.nativeActivity.hideZerovalueTokenActivity') : t('mobile.activityViews.nativeActivity.showZerovalueTokenActivity')} variant="secondary"
                onPress={() => { controller.setView({ showZero: !snapshot.view.showZero }); setOptionsOpen(false); }} />
              <Button title={t('mobile.common.done')} variant="secondary" onPress={() => setOptionsOpen(false)} />
            </Card>
          </ScrollView>
      </SafeAreaView>}
      {copyAddress !== null && <SafeAreaView style={s.modal} role="dialog" accessibilityLabel={t('mobile.activityViews.nativeActivity.copyThisAddress')} accessibilityViewIsModal>
          <ScrollView contentContainerStyle={s.modalContent}>
            <Card style={s.confirm}>
              <Text style={s.detailAmount}>{t('mobile.activityViews.nativeActivity.copyThisAddress')}</Text>
              <Text style={styles.warningText}>
                {t('mobile.activityViews.nativeActivity.historyCanContainMisleadingOrLookalikeAddressesCompareThe')}</Text>
              <Text style={s.full}>{copyAddress}</Text>
              <Button
                title={copying ? t('mobile.activityViews.nativeActivity.copying') : t('mobile.activityViews.nativeActivity.copyFullAddress')}
                disabled={copying}
                onPress={copy}
              />
              <Button
                title={t('buttons.cancel')}
                variant="secondary"
                disabled={copying}
                onPress={() => setCopyAddress(null)}
              />
              {!!feedback && <Text accessibilityRole="alert" style={feedback.failed ? styles.errorText : styles.muted}>{feedback.message}</Text>}
            </Card>
          </ScrollView>
      </SafeAreaView>}
    </SafeAreaView>
  );
}
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { paddingHorizontal: 16 },
  toolbar: { flexDirection: 'row' },
  caption: { color: colors.muted, fontSize: 12, lineHeight: 18, flex: 1 },
  list: { flex: 1 },
  hidden: { display: 'none' },
  content: { paddingHorizontal: 16, paddingBottom: 24, gap: 0 },
  detailContent: { gap: 12 },
  section: { gap: 8, paddingVertical: 8 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 40 },
  emptyTitle: { fontSize: 18, fontWeight: '600' },
  loadingMore: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 16 },
  detail: { padding: 16, gap: 10 },
  detailAmount: { fontSize: 24, lineHeight: 32, fontWeight: '600', minWidth: 0, maxWidth: '100%' },
  full: { fontSize: 14, lineHeight: 23, color: colors.text },
  label: { fontSize: 11, color: colors.muted, letterSpacing: 1 },
  build: { color: colors.muted, fontSize: 11, textAlign: 'center' },
  activityContent: { flex: 1 },
  modal: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, backgroundColor: 'rgba(0,0,0,0.8)' },
  modalContent: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  confirm: { padding: 24, gap: 20 },
});
