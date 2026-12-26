import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { needsVisibleEvmPlacementCheck } from '../../../shared/evmHistory';
import { canOpenNevmWallet } from '../../../shared/nevmWalletPort';
import { ExternalLinkSvg } from 'components/Icon/Icon';
import SkeletonLoader from 'components/Loader/SkeletonLoader';
import { useRequestScope } from 'hooks/useRequestScope';
import { useUtils } from 'hooks/useUtils';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';
import store, { RootState } from 'state/store';
import {
  selectActiveAccountWithTransactions,
  selectVaultCoreData,
} from 'state/vault/selectors';
import { TransactionsType } from 'state/vault/types';
import { KeyringAccountType } from 'types/network';
import type {
  ITransactionInfoEvm,
  ITransactionInfoUtxo,
} from 'types/useTransactionsInfo';
import { getWalletNavigationScope } from 'utils/navigationState';
import { canPublishAccountAddress } from 'utils/smartAccount/addressIdentity';
import { buildExplorerUrl, selectExplorerUrl } from 'utils/strings';

import { EvmTransactionsList } from './components/Transactions/EVM/EvmList';
import { useEvmActivityHistory } from './components/Transactions/EVM/useEvmActivityHistory';
import { useUnconfirmedUtxoActivity } from './components/Transactions/UTXO/useUnconfirmedUtxoActivity';
import { UtxoTransactionsList } from './components/Transactions/UTXO/UtxoList';

const NevmFrameHistory = React.lazy(
  () => import('../../Send/NevmFrameHistory')
);

export const TransactionsPanel = () => {
  // ✅ OPTIMIZED: Use compound selectors to reduce re-renders
  const { account: activeAccount, transactions: accountTransactions } =
    useSelector(selectActiveAccountWithTransactions);
  const { activeNetwork, isBitcoinBased, isSwitchingAccount } =
    useSelector(selectVaultCoreData);
  const explorer = useSelector(selectExplorerUrl);
  const activeAccountType = useSelector(
    (state: RootState) => state.vault.activeAccount.type
  );
  const hasHistoryStatus = isBitcoinBased || Boolean(activeNetwork.apiUrl);
  const historyMayBeIncomplete = !isBitcoinBased && !activeNetwork.apiUrl;

  const { t } = useTranslation();
  const { alert } = useUtils();
  const historyStatus = useSelector(
    (state: RootState) => state.vaultGlobal.transactionHistoryStatus
  );
  const scope = useSelector(getWalletNavigationScope);
  const frameAvailable = useSelector(canOpenNevmWallet) && !isSwitchingAccount;
  const [frameScope, setFrameScope] = useState<typeof scope>();
  const viewingFrames = frameAvailable && frameScope === scope;
  const unconfirmedUtxo = useUnconfirmedUtxoActivity(
    isBitcoinBased && Boolean(activeAccount?.xpub) && !isSwitchingAccount,
    scope,
    accountTransactions.utxoActivityReset?.[activeNetwork.chainId]?.revision
  );
  const currentHistory =
    historyStatus?.scope.account === scope.account &&
    historyStatus?.scope.network === scope.network
      ? historyStatus
      : undefined;
  const historyState = currentHistory?.state;
  const clearedAt =
    activeAccount?.evmActivityClearedAtByChainId?.[activeNetwork.chainId];
  const scopeKey = JSON.stringify([scope.account, scope.network, clearedAt]);
  const canReadLocalActivity =
    !isBitcoinBased &&
    Boolean(activeAccount?.address) &&
    (activeAccountType !== KeyringAccountType.Imported ||
      Boolean(activeAccount?.xprv));
  const activity = useEvmActivityHistory({
    includeLocal: canReadLocalActivity,
    scope,
    clearedAt,
    accountAddress: activeAccount?.address,
    chainId: activeNetwork.chainId,
    indexedTransactions: accountTransactions[TransactionsType.Ethereum][
      activeNetwork.chainId
    ] as unknown as ITransactionInfoEvm[] | undefined,
  });
  const networkTransition = useSelector(
    (state: RootState) =>
      state.vaultGlobal.networkStatus === 'connecting' ||
      state.vaultGlobal.networkStatus === 'switching'
  );
  const [failedStartScope, setFailedStartScope] = useState<string>();
  const paymentPending =
    isBitcoinBased && activeAccount?.paymentProfile === 'shrincs-pending';
  const needsInitialRead =
    !viewingFrames &&
    hasHistoryStatus &&
    !paymentPending &&
    !historyState &&
    !networkTransition &&
    !isSwitchingAccount;
  useEffect(() => {
    setFailedStartScope(undefined);
    if (!needsInitialRead) return;
    let current = true;
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        await controllerEmitter(
          ['wallet', 'refreshTransactionHistory'],
          [{ account: scope.account, network: scope.network }, true]
        );
      } catch {
        if (current) setFailedStartScope(scopeKey);
      }
    });
    return () => {
      current = false;
    };
  }, [needsInitialRead, scopeKey, scope.account, scope.network]);
  const rpcRows =
    accountTransactions[TransactionsType.Ethereum][activeNetwork.chainId];
  const rpcRowsRef = useRef(rpcRows);
  rpcRowsRef.current = rpcRows;
  const refreshRpcRows =
    historyMayBeIncomplete &&
    rpcRows?.some((row) => needsVisibleEvmPlacementCheck(row));
  const refreshVisibleHistory =
    !isBitcoinBased &&
    (refreshRpcRows ||
      (Boolean(activeNetwork.apiUrl) &&
        (historyState === 'ready' || historyState === 'error'))) &&
    !networkTransition &&
    !isSwitchingAccount;
  const historyCheckedAt = currentHistory?.checkedAt;
  const refreshSavedPlacement =
    activity.hasUnresolvedSavedPlacement &&
    !networkTransition &&
    !isSwitchingAccount;
  const refreshSavedPlacementRef = useRef(activity.refreshSavedPlacement);
  refreshSavedPlacementRef.current = activity.refreshSavedPlacement;
  useEffect(() => {
    if (viewingFrames || (!refreshVisibleHistory && !refreshSavedPlacement))
      return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (refreshSavedPlacement) void refreshSavedPlacementRef.current();
      if (
        refreshVisibleHistory &&
        (!refreshRpcRows ||
          rpcRowsRef.current?.some((row) => needsVisibleEvmPlacementCheck(row)))
      )
        void controllerEmitter(
          ['wallet', 'refreshTransactionHistory'],
          [scope, 'visible']
        ).catch(() => undefined);
    };
    if (
      refreshRpcRows ||
      refreshSavedPlacement ||
      (historyCheckedAt !== undefined &&
        Date.now() - historyCheckedAt >= 15_000)
    )
      void refresh();
    const interval = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [
    viewingFrames,
    refreshVisibleHistory,
    refreshRpcRows,
    refreshSavedPlacement,
    historyCheckedAt,
    scope,
  ]);
  const startFailed = needsInitialRead && failedStartScope === scopeKey;
  const beginRetry = useRequestScope(scopeKey);
  const retryPending = useRef<() => boolean>();
  const [retryScope, setRetryScope] = useState<string>();
  const isRetrying = retryScope === scopeKey && retryPending.current?.();
  const mayRetryHistory =
    hasHistoryStatus && (historyState === 'error' || startFailed);
  const mayRetryLocalActivity =
    activity.unavailable && !activity.olderRows.loading;
  const retryHistory = async () => {
    if (
      retryPending.current?.() ||
      (!mayRetryHistory && !mayRetryLocalActivity)
    )
      return;
    const isCurrent = beginRetry();
    retryPending.current = isCurrent;
    const previousStatus =
      store.getState().vaultGlobal.transactionHistoryStatus;
    setRetryScope(scopeKey);
    const retryIndexedHistory = async () => {
      try {
        await controllerEmitter(
          ['wallet', 'refreshTransactionHistory'],
          [scope]
        );
      } catch {
        const status = store.getState().vaultGlobal.transactionHistoryStatus;
        if (
          isCurrent() &&
          (status?.state !== 'error' ||
            status.requestId === previousStatus?.requestId ||
            status.scope.account !== scope.account ||
            status.scope.network !== scope.network)
        )
          alert.error(t('send.unableToLoad'));
      }
    };
    try {
      await Promise.all([
        mayRetryHistory ? retryIndexedHistory() : undefined,
        mayRetryLocalActivity ? activity.retry() : undefined,
      ]);
    } finally {
      if (isCurrent()) {
        retryPending.current = undefined;
        setRetryScope(undefined);
      }
    }
  };

  const utxoTransactions = useMemo<ITransactionInfoUtxo[]>(() => {
    if (!isBitcoinBased) {
      return [];
    }
    const sysTxs =
      accountTransactions[TransactionsType.Syscoin][activeNetwork.chainId];
    return (sysTxs || []) as unknown as ITransactionInfoUtxo[];
  }, [accountTransactions, activeNetwork.chainId, isBitcoinBased]);
  const transactions = isBitcoinBased
    ? utxoTransactions
    : activity.transactions;
  const hasTransactions =
    transactions.length > 0 ||
    unconfirmedUtxo.length > 0 ||
    (!isBitcoinBased && activity.signedOperations.length > 0);

  // ✅ MEMOIZED: Component definitions to prevent recreation
  const NoTransactionsComponent = useMemo(
    () => (
      <div className="flex items-center justify-center pt-3 pb-6 text-brand-white text-sm">
        <p
          role={!isBitcoinBased ? 'status' : undefined}
          className={
            !isBitcoinBased ? 'min-w-0 break-words px-4 text-center' : undefined
          }
        >
          {t(
            historyMayBeIncomplete
              ? 'home.historyMayBeIncomplete'
              : isBitcoinBased
              ? 'home.youHaveNoTxs'
              : 'home.noIndexedActivity'
          )}
        </p>
      </div>
    ),
    [historyMayBeIncomplete, isBitcoinBased, t]
  );

  const TransactionSkeleton = useMemo(
    () => (
      <div className="p-4 mt-8 w-full mb-9 text-white text-base bg-brand-blue600">
        <div className="space-y-3">
          {[...Array(3)].map((_, index) => (
            <div
              key={index}
              className="flex items-center justify-between gap-x-3 p-3 bg-brand-blue500 rounded-lg"
            >
              <div className="flex min-w-0 items-center space-x-3">
                <SkeletonLoader
                  width="40px"
                  height="40px"
                  className="shrink-0"
                />
                <div className="min-w-0 w-[120px] space-y-1">
                  <SkeletonLoader
                    width="100%"
                    height="16px"
                    className="max-w-[120px]"
                  />
                  <SkeletonLoader
                    width="100%"
                    height="12px"
                    className="max-w-[80px]"
                  />
                </div>
              </div>
              <div className="shrink-0 text-right space-y-1">
                <SkeletonLoader width="100px" height="16px" />
                <SkeletonLoader width="60px" height="12px" />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-center text-xs text-brand-gray200">
          {t('networkConnection.loadingTransactions')}
        </p>
      </div>
    ),
    [t]
  );

  // ✅ OPTIMIZED: Memoized explorer component with proper dependencies
  const OpenTransactionExplorer = useMemo(() => {
    if (
      !activeAccount ||
      !explorer ||
      !canPublishAccountAddress(
        activeAccount,
        activeAccountType,
        activeNetwork.chainId
      )
    )
      return null;

    const { xpub, address: userAddress, isImported } = activeAccount as any;

    // Use xpub for UTXO accounts when available, including imported extended-key accounts.
    // Only fall back to /address for:
    // - EVM chains (always address)
    // - UTXO single-address imports (WIF) where xpub === address
    // - missing xpub
    const isSingleAddressUtxoImport =
      Boolean(isImported) && Boolean(xpub) && xpub === userAddress;
    const useAddressPathForUtxo =
      isBitcoinBased && (!xpub || isSingleAddressUtxoImport);
    const pathSegment = isBitcoinBased
      ? useAddressPathForUtxo
        ? 'address'
        : 'xpub'
      : 'address';
    const identifier = isBitcoinBased
      ? useAddressPathForUtxo
        ? userAddress
        : xpub
      : userAddress;

    const openExplorer = () => {
      const state = store.getState();
      const currentRef = state.vault.activeAccount;
      const currentAccount =
        state.vault.accounts[currentRef.type]?.[currentRef.id];
      const currentScope = getWalletNavigationScope();
      if (
        currentScope.account !== scope.account ||
        currentScope.network !== scope.network ||
        selectExplorerUrl(state) !== explorer ||
        !canPublishAccountAddress(
          currentAccount,
          currentRef.type,
          state.vault.activeNetwork.chainId
        )
      )
        return;
      window.open(
        buildExplorerUrl(explorer, pathSegment, identifier),
        '_blank'
      );
    };

    return (
      <div className="flex min-w-0 items-center justify-center gap-2">
        <ExternalLinkSvg />
        <button
          type="button"
          className="min-w-0 break-words text-center text-sm font-normal underline bg-transparent border-none cursor-pointer"
          onClick={openExplorer}
        >
          {t('home.seeAllTxs')}
        </button>
      </div>
    );
  }, [
    activeAccount,
    activeAccountType,
    activeNetwork.chainId,
    explorer,
    isBitcoinBased,
    scope.account,
    scope.network,
    t,
  ]);

  // Configured explorer history, like UTXO, requires an actual scoped read.
  // Networks without an explorer retain the existing RPC settle behavior.
  const isPollingUpdate = useSelector(
    (state: RootState) => state.vaultGlobal.isPollingUpdate
  );
  const settleKey = `${(activeAccount as any)?.address ?? ''}:${
    activeNetwork.chainId
  }`;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const hasSettled = settledKey === settleKey;
  const sawPollRef = useRef(false);

  useEffect(() => {
    sawPollRef.current = false;
  }, [settleKey]);

  useEffect(() => {
    if (hasTransactions) setSettledKey(settleKey);
  }, [hasTransactions, settleKey]);

  useEffect(() => {
    if (isPollingUpdate) {
      sawPollRef.current = true;
      return;
    }
    if (sawPollRef.current) setSettledKey(settleKey);
  }, [isPollingUpdate, settleKey]);

  useEffect(() => {
    if (hasSettled) return;
    // Zero-tx accounts never get a settle signal (empty fetches don't
    // dispatch), so fall through to the empty state quickly instead of
    // holding the skeleton for seconds.
    const timeout = setTimeout(() => setSettledKey(settleKey), 1200);
    return () => clearTimeout(timeout);
  }, [settleKey, hasSettled]);

  if (paymentPending && !hasTransactions && !isSwitchingAccount) {
    return (
      <p role="status" className="mt-4 text-center text-sm text-brand-gray200">
        {t('receive.addressUnavailable')}
      </p>
    );
  }
  const isLoading =
    isSwitchingAccount ||
    (!hasTransactions &&
      (activity.olderRows.loading ||
        (hasHistoryStatus
          ? historyState !== 'ready' && historyState !== 'error' && !startFailed
          : !hasSettled)));
  const historyUnavailable = mayRetryHistory || activity.unavailable;
  const showHistoryRetry =
    mayRetryHistory || activity.unavailable || isRetrying;
  const historyRetry = showHistoryRetry && (
    <div
      className={
        hasTransactions
          ? 'flex min-w-0 items-center justify-center gap-3 text-sm text-brand-gray200'
          : 'mt-4 text-center text-sm text-brand-gray200'
      }
    >
      <p role="status" className="min-h-[1.25rem] min-w-0 break-words">
        {isRetrying
          ? t('networkConnection.loadingTransactions')
          : historyUnavailable
          ? t('send.unableToLoad')
          : null}
      </p>
      <button
        type="button"
        className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full border border-brand-royalbluemedium px-4 text-brand-white hover:bg-brand-royalblue focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royalbluemedium ${
          hasTransactions ? '' : 'mt-2'
        }`}
        disabled={
          Boolean(isRetrying) || (!mayRetryHistory && !mayRetryLocalActivity)
        }
        onClick={retryHistory}
      >
        {t('receive.retry')}
      </button>
    </div>
  );
  const explorerLink =
    (hasTransactions || !isLoading) && OpenTransactionExplorer;
  const showFooter =
    (hasTransactions && (hasHistoryStatus || canReadLocalActivity)) ||
    explorerLink ||
    showHistoryRetry;

  if (viewingFrames)
    return (
      <div className="mt-8 w-full">
        <NevmFrameHistory
          chainId={Number(activeNetwork.chainId) === 5700 ? 5700 : 57}
          onExit={() => setFrameScope(undefined)}
        />
      </div>
    );
  return (
    <>
      {frameAvailable && (
        <button
          type="button"
          className="mt-8 min-h-[44px] text-sm underline"
          onClick={() => setFrameScope(scope)}
        >
          {t('nevmPayment.history')}
        </button>
      )}
      {isLoading && !hasTransactions && !isRetrying && TransactionSkeleton}
      {(hasTransactions || !isLoading || showHistoryRetry) && (
        <div
          id={hasTransactions ? 'activity-panel-list' : 'activity-panel-empty'}
          className={
            hasTransactions
              ? 'p-4 mt-8 w-full mb-9 text-white text-base bg-brand-blue600'
              : 'w-full mt-8 text-white bg-brand-blue600'
          }
        >
          {hasTransactions ? (
            <>
              {historyMayBeIncomplete && (
                <p role="status" className="mb-3 text-sm text-brand-gray200">
                  {t('home.historyMayBeIncomplete')}
                </p>
              )}
              {isBitcoinBased ? (
                <UtxoTransactionsList
                  userTransactions={utxoTransactions}
                  unconfirmed={unconfirmedUtxo}
                  firstPageHasMore={currentHistory?.explorerHasMore}
                />
              ) : (
                <EvmTransactionsList
                  displacedWindow={currentHistory?.displacedEvmWindow}
                  explorerHasMore={currentHistory?.explorerHasMore === true}
                  userTransactions={activity.transactions}
                  olderRows={activity.olderRows}
                  smartCancellationHashes={activity.smartCancellationHashes}
                  smartCancellationRetries={activity.smartCancellationRetries}
                  pendingSmartCancellationTargets={
                    activity.pendingSmartCancellationTargets
                  }
                  smartSignedOperations={activity.signedOperations}
                />
              )}
            </>
          ) : !isLoading && !historyUnavailable ? (
            NoTransactionsComponent
          ) : null}
          {showFooter && (
            <div
              className={
                hasTransactions
                  ? 'mt-5 flex h-11 items-center justify-center gap-4'
                  : 'mt-5 space-y-3'
              }
            >
              {explorerLink}
              {historyRetry}
            </div>
          )}
        </div>
      )}
    </>
  );
};
