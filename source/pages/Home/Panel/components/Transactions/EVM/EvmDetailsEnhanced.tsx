import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { shallowEqual, useSelector } from 'react-redux';

import {
  getEvmFrameTransfers,
  isZkSysHistoryFrame,
} from '../../../../../../shared/evmHistory';
import {
  type EvmTransactionDisplayInfo,
  getEvmTransactionDisplayInfo,
} from '../../../../../../shared/evmTransactionDisplay';
import {
  filterSmartAccountNativeRecipientOperations,
  projectSmartAccountNativePayment,
} from '../../../../../../shared/smartAccountExecutions';
import {
  projectEvmActivityRow,
  type EvmActivitySummary,
} from '../../../../../../wallet/evmActivityRow';
import {
  decodeSmartAccountOperations,
  getSmartAccountOperationOutcome,
} from '../../../../../../wallet/smartAccountActivity';
import { EnhancedEvmTxDetailsLabelsToKeep } from '../utils/txLabelsDetail';
import {
  TransactionHeader,
  TransactionDetailsList,
  TransactionEventLogs,
  DecodedTransactionParams,
} from 'components/TransactionDetails';
import { SmartAccountFeePayer } from 'components/TransactionDetails/SmartAccountFeePayer';
import { useTransactionsListConfig, useUtils } from 'hooks/index';
import { useContextualState } from 'hooks/useContextualState';
import { useController } from 'hooks/useController';
import { controllerEmitter as readWallet } from 'scripts/Background/controllers/controllerEmitter';
import type { IEvmTransactionResponse } from 'scripts/Background/controllers/transactions/types';
import { RootState } from 'state/store';
import {
  selectActiveAccount,
  selectActiveAccountTransactions,
  selectValidEnsCache,
} from 'state/vault/selectors';
import { KeyringAccountType } from 'types/network';
import { IDecodedTx } from 'types/transactions';
import {
  getEvmHistoryAddressCopyRisk,
  getTrustedEvmRecipients,
} from 'utils/addressPoisoning';
import { formatMethodName } from 'utils/commonMethodSignatures';
import { formatUnits } from 'utils/ethersV6Compat';
import {
  EVM_TRANSACTION_HISTORY_SOURCE,
  parseEvmInteger,
} from 'utils/evmNonce';
import {
  buildEvmMinedNonceIndex,
  getEvmSettlementStatus,
  hasEvmCancellationIntent,
  evmSettlementLabel,
  evmSettlementClass,
} from 'utils/evmReplacement';
import { camelCaseToText } from 'utils/index';
import { getWalletNavigationScope } from 'utils/navigationState';
import {
  getPaliEntryPointAddress,
  paliEntryPointInterface,
} from 'utils/smartAccount/contracts';
import { isRoutescanApiUrl } from 'utils/tokenDiscovery';
import { translateTransactionType } from 'utils/transactionDisplay';
import {
  getTransactionDisplayInfo,
  getSmartAccountDisplayTransaction,
  getSmartAccountExecutionTransactions,
} from 'utils/transactions';
import { isTransactionInBlock } from 'utils/transactionUtils';

import {
  compactReplacementWinner,
  mergeReplacementWinnerIndex,
  replacementHash,
  ReplacementWinner,
} from './replacementWinner';
import type { ReportedFrameFee } from '../../../../../../shared/evmTransactionObservation';

type LiveObservation = { summary?: string; token: object };
type DetailsRead = {
  data: any;
  fromProvider: boolean;
  observationAtRead: object;
  summaryAtRead?: string;
};
// Transaction details cache with TTL (5 minutes)
const txDetailsCache = new Map<
  string,
  DetailsRead & { observation: LiveObservation; timestamp: number }
>();
const decodedTxCache = new Map<
  string,
  { data: IDecodedTx | null; timestamp: number }
>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const BLOCK_FIELDS = ['blockNumber', 'blockHash', 'confirmations', 'timestamp'];
const STATUS_FIELDS = ['status', 'success', 'isError', 'txreceipt_status'];
const HANDLE_OPS_SELECTOR =
  paliEntryPointInterface.getFunction('handleOps')!.selector;
const hasHandleOpsInput = (transaction: any) =>
  String(transaction?.input || transaction?.data || '')
    .toLowerCase()
    .startsWith(HANDLE_OPS_SELECTOR);
const isEntryPointBundle = (transaction: any, entryPoint: string) =>
  typeof transaction?.to === 'string' &&
  transaction.to.toLowerCase() === entryPoint &&
  hasHandleOpsInput(transaction);
const settlementSnapshot = (
  summary: any,
  fields = [...BLOCK_FIELDS, ...STATUS_FIELDS]
) =>
  JSON.stringify(
    fields.map((field) => {
      const value = summary?.[field];
      if (field === 'blockHash') return String(value || '').toLowerCase();
      const numeric = parseEvmInteger(value);
      if (field === 'blockNumber') return numeric || null;
      return value === null || value === undefined
        ? null
        : numeric ?? String(value).toLowerCase();
    })
  );

const mergeTransactionDetails = (
  summary: any,
  enhanced: any,
  preferSummaryStatus: boolean,
  fromProvider: boolean
) => {
  const merged = { ...summary, ...enhanced };
  const freshReorg =
    isTransactionInBlock(enhanced) &&
    summary?.blockHash &&
    enhanced?.blockHash &&
    String(summary.blockHash).toLowerCase() !==
      String(enhanced.blockHash).toLowerCase();
  // Intent and replacement links are wallet annotations, not RPC fields.
  for (const field of [
    'isCancel',
    'isCanceled',
    'isSpeedUp',
    'isReplaced',
    'replacesHash',
    'replacementRootHash',
  ]) {
    if (summary?.[field] !== undefined) merged[field] = summary[field];
    else delete merged[field];
  }
  // A scoped Frame lookup can return to pending or fail at fewer
  // confirmations. Only a later live placement or outcome supersedes it.
  if (
    fromProvider &&
    enhanced &&
    isZkSysHistoryFrame(merged) &&
    !preferSummaryStatus
  ) {
    for (const field of [...BLOCK_FIELDS, ...STATUS_FIELDS, 'logs'])
      if (enhanced[field] === undefined) delete merged[field];
    return merged;
  }
  if (
    summary &&
    enhanced &&
    (preferSummaryStatus ||
      (!freshReorg &&
        Number(summary.confirmations ?? -1) >
          Number(enhanced.confirmations ?? -1)) ||
      (isTransactionInBlock(summary) && !isTransactionInBlock(enhanced)))
  ) {
    const changedBlock =
      isTransactionInBlock(enhanced) &&
      settlementSnapshot(summary, BLOCK_FIELDS.slice(0, 2)) !==
        settlementSnapshot(enhanced, BLOCK_FIELDS.slice(0, 2));
    for (const field of BLOCK_FIELDS) {
      if (summary[field] !== undefined) merged[field] = summary[field];
      else delete merged[field];
    }
    for (const field of [
      ...STATUS_FIELDS,
      'logs',
      'gasUsed',
      'cumulativeGasUsed',
      'effectiveGasPrice',
      'transactionIndex',
      'revertReason',
      'contractAddress',
      'l1Fee',
      'l1GasPrice',
      'l1GasUsed',
      'l1FeeScalar',
    ]) {
      if (summary[field] !== null && summary[field] !== undefined)
        merged[field] = summary[field];
      else if (changedBlock) delete merged[field];
    }
  }
  return merged;
};

export const EvmTransactionDetailsEnhanced = ({
  hash,
  tx,
  replacementWinnerHash,
  replacementWinner,
}: {
  hash: string;
  replacementWinner?: ReplacementWinner;
  replacementWinnerHash?: string;
  tx?: IEvmTransactionResponse;
}) => {
  const { controllerEmitter } = useController();
  // Use valid (non-expired) ENS cache for security
  const ensCache = useSelector(selectValidEnsCache);
  const { activeNetwork, activeAccount } = useSelector(
    (state: RootState) => state.vault
  );
  const { chainId, currency, apiUrl } = activeNetwork;
  const entryPoint = getPaliEntryPointAddress(chainId).toLowerCase();

  // Use proper selectors
  const currentAccount = useSelector(selectActiveAccount);
  const normalizedHash = hash.toLowerCase();
  const walletScope = useSelector(getWalletNavigationScope, shallowEqual);
  const scope = `${walletScope.account}:${walletScope.network}:${normalizedHash}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // Local intent enriches the ordinary details view. Status comes from the network.
  const canReadLocal =
    Boolean(currentAccount?.address) &&
    (activeAccount?.type !== KeyringAccountType.Imported ||
      Boolean(currentAccount?.xprv));
  const [localRead, setLocalRead] = useContextualState<
    EvmActivitySummary | 'loading' | 'failed' | null
  >(scope, 'loading');
  const [localRetry, setLocalRetry] = useContextualState(scope, 0);
  const localTransaction =
    canReadLocal && typeof localRead === 'object' ? localRead : null;
  useEffect(() => {
    if (!canReadLocal) return;
    let active = true;
    void readWallet(
      ['wallet', 'getSavedEvmTransaction'],
      [hash, walletScope],
      10000,
      false
    )
      .then((result) => {
        if (!active || scopeRef.current !== scope) return;
        const summary = result as EvmActivitySummary | null;
        setLocalRead(
          summary?.hash?.toLowerCase() === normalizedHash &&
            parseEvmInteger(summary.chainId) === chainId
            ? summary
            : null
        );
      })
      .catch(() => {
        if (active && scopeRef.current === scope) setLocalRead('failed');
      });
    return () => {
      active = false;
    };
  }, [scope, normalizedHash, chainId, canReadLocal, localRetry]);
  const savedSummary = useMemo(
    () =>
      localTransaction ? projectEvmActivityRow(localTransaction) : undefined,
    [localTransaction]
  );
  const savedSmartAccountCancellation =
    localTransaction?.smartAccount?.cancellation === true;
  const copyContextRef = useRef({ active: true, sequence: 0 });
  useEffect(() => {
    copyContextRef.current.active = true;
    return () => {
      copyContextRef.current.active = false;
      copyContextRef.current.sequence += 1;
    };
  }, [scope]);
  const matchesChain = (data: any) =>
    data?.chainId === undefined || parseEvmInteger(data.chainId) === chainId;
  const matchingTx =
    tx?.hash?.toLowerCase() === normalizedHash && matchesChain(tx)
      ? tx
      : undefined;
  const frameLookup = isZkSysHistoryFrame(matchingTx);
  const matchesHash = (data: any) =>
    typeof data?.hash === 'string' &&
    data.hash.toLowerCase() === normalizedHash &&
    matchesChain(data);
  const usableLookup = (data: any) =>
    matchesHash(data) &&
    (matchingTx ||
      (typeof data.from === 'string' &&
        data.value !== undefined &&
        data.value !== null));
  const activeAccountTransactions = useSelector(
    selectActiveAccountTransactions
  );
  const history = activeAccountTransactions?.ethereum?.[chainId] || [];
  const liveSummary =
    matchingTx && history.includes(matchingTx)
      ? settlementSnapshot(
          matchingTx,
          frameLookup
            ? ['blockNumber', 'blockHash', ...STATUS_FIELDS]
            : undefined
        )
      : undefined;
  const cachedRead = txDetailsCache.get(scope);
  const freshCache =
    cachedRead && Date.now() - cachedRead.timestamp < CACHE_TTL
      ? cachedRead
      : undefined;
  const observationRef = useRef({
    scope,
    value: freshCache?.observation || { summary: liveSummary, token: {} },
  });
  if (observationRef.current.scope !== scope)
    observationRef.current = {
      scope,
      value: freshCache?.observation || { summary: liveSummary, token: {} },
    };
  const previousObservation = observationRef.current.value;
  if (liveSummary !== undefined && liveSummary !== previousObservation.summary)
    observationRef.current.value = {
      summary: liveSummary,
      // A first pending summary may lag a fresh mined lookup. A first mined
      // observation, and later changes including A -> B -> A, are newer.
      token:
        previousObservation.summary === undefined &&
        !isTransactionInBlock(matchingTx)
          ? previousObservation.token
          : {},
    };
  const observation = observationRef.current.value;
  // Preserve observed transitions across remounts without comparing unrelated
  // mount-local counters, or extending the existing bounded cache's TTL.
  if (freshCache) freshCache.observation = observation;
  const minedNonceIndex = useMemo(
    () => buildEvmMinedNonceIndex(history, chainId),
    [activeAccountTransactions, chainId]
  );
  const winnerHash =
    replacementHash(normalizedHash) &&
    replacementHash(replacementWinnerHash) !== normalizedHash
      ? replacementHash(replacementWinnerHash)
      : undefined;
  const hasLiveWinner = Boolean(
    winnerHash &&
      history.some((row: any) => replacementHash(row?.hash) === winnerHash)
  );
  const winnerScope = `${scope}:${winnerHash || ''}`;
  const [winnerLookup, setWinnerLookup] = useContextualState<{
    candidate?: ReplacementWinner;
    settled: boolean;
  }>(winnerScope, { settled: false });
  const trustedRecipients = useMemo(
    () =>
      getTrustedEvmRecipients(
        activeAccountTransactions?.ethereum?.[chainId] || [],
        currentAccount?.address || ''
      ),
    [activeAccountTransactions, chainId, currentAccount?.address]
  );

  const { alert } = useUtils();
  const { t, i18n } = useTranslation();

  const { getTxStatusIcons, getTxType } = useTransactionsListConfig();

  const [detailsRead, setDetailsRead] = useContextualState<DetailsRead | null>(
    scope,
    null
  );
  const refreshSupersededRead =
    liveSummary === undefined &&
    Boolean(
      (detailsRead && detailsRead.observationAtRead !== observation.token) ||
        (freshCache && freshCache.observationAtRead !== observation.token)
    );
  // A disappearing history row must not restore an already superseded body or
  // route snapshot. Revalidate once through the same scoped lookup lifecycle.
  const usableSummary = refreshSupersededRead
    ? undefined
    : matchingTx || savedSummary;
  const enhancedDetails = refreshSupersededRead
    ? null
    : detailsRead?.data ?? null;
  const [isLoadingDetails, setIsLoadingDetails] = useContextualState(
    scope,
    Boolean(hash)
  );
  const [lookupFailed, setLookupFailed] = useContextualState(scope, false);
  const [lookupRetry, setLookupRetry] = useContextualState(scope, 0);

  let isTxSent: boolean;
  const mergedTransaction = useMemo(
    () =>
      usableSummary || enhancedDetails
        ? mergeTransactionDetails(
            usableSummary,
            enhancedDetails,
            // Only newly observed live settlement data supersedes the read;
            // cloned unchanged history and old route snapshots do not.
            Boolean(
              liveSummary !== undefined &&
                ((detailsRead?.observationAtRead &&
                  detailsRead.observationAtRead !== observation.token) ||
                  (liveSummary !== detailsRead?.summaryAtRead &&
                    (detailsRead?.summaryAtRead !== undefined ||
                      isTransactionInBlock(matchingTx) ||
                      !isTransactionInBlock(enhancedDetails))))
            ),
            detailsRead?.fromProvider === true
          )
        : undefined,
    [
      usableSummary,
      enhancedDetails,
      detailsRead,
      liveSummary,
      observation.token,
    ]
  );
  // An EntryPoint bundle may contain many accounts. Never fall back to its first
  // operation when restoring this account's details from an outer hash alone.
  const displayContext = useMemo(() => {
    if (!mergedTransaction)
      return { transaction: undefined, isOperation: false };
    const input = String(
      mergedTransaction.input || mergedTransaction.data || ''
    );
    if (isZkSysHistoryFrame(mergedTransaction)) {
      // An indexed hint is enough for the list. Never reinstate it over
      // a missing or contradicted receipt on the review screen.
      const placed =
        detailsRead?.fromProvider &&
        enhancedDetails?.blockHash &&
        String(enhancedDetails.blockHash).toLowerCase() ===
          String(mergedTransaction.blockHash).toLowerCase() &&
        Number(enhancedDetails.blockNumber) ===
          Number(mergedTransaction.blockNumber);
      const account = currentAccount?.address?.toLowerCase() || '';
      const current =
        placed && detailsRead?.observationAtRead === observation.token;
      const partialFrame =
        current &&
        enhancedDetails.partialFrame === true &&
        enhancedDetails.success === false;
      const { nativeTransfers, tokenTransfers, incomplete } =
        getEvmFrameTransfers(
          mergedTransaction,
          account,
          placed ? enhancedDetails.logs ?? [] : [],
          partialFrame
        );
      const indexed =
        mergedTransaction.nativeTransfers?.length ||
        mergedTransaction.frameCandidateFor === account ||
        Boolean(mergedTransaction.tokenTransfer) ||
        mergedTransaction.historySource ===
          EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer;
      // An earlier frame can complete even when the whole transaction failed.
      // Show its individual movements without attributing an outer amount.
      const transfers =
        partialFrame || nativeTransfers.length > 1
          ? [...nativeTransfers, ...tokenTransfers].sort(
              (a, b) => a.logIndex - b.logIndex
            )
          : nativeTransfers.length || indexed
          ? tokenTransfers
          : [];
      return {
        partialFrame,
        incomplete,
        transaction:
          incomplete || partialFrame || (indexed && !nativeTransfers.length)
            ? undefined
            : { ...mergedTransaction, nativeTransfers },
        isOperation: false,
        frame: true,
        reportedFrameFee: current
          ? enhancedDetails.reportedFrameFee
          : undefined,
        frameEvents: transfers.length
          ? { account, chainId, transfers }
          : undefined,
      };
    }
    if (!hasHandleOpsInput(mergedTransaction)) {
      return { transaction: mergedTransaction, isOperation: false };
    }
    const origin =
      (matchingTx as any)?.smartAccountExecutionFrom || currentAccount?.address;
    const accountAddress = origin?.toLowerCase();
    const anchored = {
      ...mergedTransaction,
      smartAccountExecutionFrom: origin,
    };
    if (String(mergedTransaction.to || '').toLowerCase() !== entryPoint) {
      return { transaction: undefined, isOperation: true, success: undefined };
    }
    let success: boolean | undefined;
    const currentAddress = currentAccount?.address?.toLowerCase();
    const originIdentities = decodeSmartAccountOperations({
      chainId: String(chainId),
      hash: normalizedHash,
      payer: mergedTransaction.from,
      nonce: parseEvmInteger(mergedTransaction.nonce) ?? -1,
      to: mergedTransaction.to ?? null,
      value: String(mergedTransaction.value ?? '0'),
      data: input,
    }).filter((identity) => identity.account.toLowerCase() === accountAddress);
    const identities = currentAddress
      ? filterSmartAccountNativeRecipientOperations(
          originIdentities,
          currentAddress
        )
      : [];
    const isOuterPayer =
      currentAddress === mergedTransaction.from?.toLowerCase();
    if (isOuterPayer && !identities.length)
      return {
        transaction: mergedTransaction,
        isOperation: false,
        outerPayerOnly: true,
      };
    const incomingPayment =
      accountAddress !== currentAddress && currentAddress
        ? projectSmartAccountNativePayment(identities, {
            chainId,
            sender: origin,
            recipient: currentAccount!.address,
          })
        : undefined;
    if (accountAddress !== currentAddress && !incomingPayment)
      return { transaction: undefined, isOperation: true, success: undefined };
    const executions = getSmartAccountExecutionTransactions(anchored, {
      requireMatchingSmartAccount: true,
    });
    if (isTransactionInBlock(mergedTransaction) && identities.length) {
      try {
        // A reverted outer receipt cannot have executed an inner operation.
        // A successful outer receipt still needs every exact inner event.
        const sameOuterBlock =
          enhancedDetails?.blockHash &&
          String(enhancedDetails.blockHash).toLowerCase() ===
            String(mergedTransaction.blockHash).toLowerCase() &&
          parseEvmInteger(enhancedDetails.blockNumber) ===
            parseEvmInteger(mergedTransaction.blockNumber);
        success =
          sameOuterBlock &&
          getEvmSettlementStatus(enhancedDetails, chainId) === 'failed'
            ? false
            : getSmartAccountOperationOutcome(
                {
                  account: identities[0].account,
                  chainId: String(chainId),
                  hash: normalizedHash,
                  operations: identities.map(
                    ({ operationHash, operationNonce }) => ({
                      operationHash,
                      operationNonce,
                    })
                  ),
                },
                {
                  hash: mergedTransaction.blockHash,
                  number: String(
                    parseEvmInteger(mergedTransaction.blockNumber)
                  ),
                },
                mergedTransaction.logs
              ) === 'confirmed';
      } catch {
        // Missing or conflicting inner evidence cannot inherit outer success.
      }
    }
    return {
      transaction:
        success === true && (incomingPayment || executions.length)
          ? incomingPayment ?? getSmartAccountDisplayTransaction(anchored)
          : undefined,
      isOperation: true,
      success,
    };
  }, [
    mergedTransaction,
    detailsRead?.fromProvider,
    detailsRead?.observationAtRead,
    observation.token,
    matchingTx,
    enhancedDetails,
    currentAccount?.address,
    chainId,
    entryPoint,
    normalizedHash,
  ]);
  const displayTransaction = displayContext.transaction;
  const displayScope = JSON.stringify([
    scope,
    settlementSnapshot(mergedTransaction, [
      'blockNumber',
      'blockHash',
      ...STATUS_FIELDS,
    ]),
    displayTransaction?.nativeTransfers?.length === 1
      ? displayTransaction.nativeTransfers[0]
      : displayTransaction?.nativeTransfers?.length,
  ]);
  const [transactionDisplayInfo, setTransactionDisplayInfo] =
    useContextualState<EvmTransactionDisplayInfo | null>(displayScope, null);
  let transactionTx: IEvmTransactionResponse | undefined = mergedTransaction;
  const decodeInput = transactionTx?.data || transactionTx?.input;
  const localSignedToken =
    (transactionTx as any)?.historySource ===
      EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned &&
    Boolean((transactionTx as any)?.tokenTransfer);
  const localSignedCollectible =
    (transactionTx as any)?.historySource ===
      EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned &&
    Boolean((transactionTx as any)?.collectibleTransfer);
  const decodeScope = JSON.stringify([
    scope,
    transactionTx?.to,
    decodeInput,
    localSignedToken,
    localSignedCollectible,
  ]);
  const [decodedTxData, setDecodedTxData] =
    useContextualState<IDecodedTx | null>(decodeScope, null);
  // An incidental rerender must not retry a failed read. A deliberate revisit
  // or a different payload gets a fresh attempt without caching that failure.
  const decodeAttempt = useRef({
    scope: decodeScope,
    failed: false,
    pending: null as Promise<IDecodedTx | null> | null,
  });
  if (decodeAttempt.current.scope !== decodeScope)
    decodeAttempt.current = {
      scope: decodeScope,
      failed: false,
      pending: null,
    };
  const candidate = winnerLookup.settled
    ? winnerLookup.candidate
    : replacementWinner;
  const settlementIndex = useMemo(
    () =>
      mergeReplacementWinnerIndex(
        history,
        mergedTransaction,
        replacementHash(candidate?.hash) === winnerHash ? candidate : undefined,
        chainId,
        minedNonceIndex
      ),
    [mergedTransaction, candidate, winnerHash, minedNonceIndex, chainId]
  );

  // A paginated proof is provisional. Revalidate once per scoped details visit,
  // without using the original transaction's five-minute lookup cache.
  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled && scopeRef.current === scope;
    if (!winnerHash || hasLiveWinner) {
      setWinnerLookup({ settled: true });
      return;
    }
    const fetchWinner = async () => {
      try {
        const result: any = await controllerEmitter(
          ['wallet', 'getEvmTransactionFromProvider'],
          [winnerHash]
        );
        if (isCurrent())
          setWinnerLookup({
            settled: true,
            candidate:
              replacementHash(result?.hash) === winnerHash
                ? compactReplacementWinner(result, chainId)
                : undefined,
          });
      } catch {
        if (isCurrent()) setWinnerLookup({ settled: true });
      }
    };
    fetchWinner();
    return () => {
      cancelled = true;
    };
  }, [scope, winnerHash, hasLiveWinner]);

  // Helper function to get appropriate copy message based on field label
  const getCopyMessage = (label: string) => {
    switch (label.toLowerCase()) {
      case 'from':
      case 'to':
        return t('home.addressCopied');
      case 'hash':
      case 'block hash':
      case 'txid':
      case 'transaction id':
        return t('home.hashCopied');
      case 'input': // Hex data
        return t('send.hexDataCopied');
      case 'method':
      case 'function':
      case 'action':
      case 'revert reason':
      case 'success':
      case 'value':
      case 'confirmations':
      case 'timestamp':
      case 'block time':
      case 'gas used':
      case 'gas price':
      case 'max fee per gas':
      case 'max priority fee per gas':
      case 'nonce':
      case 'fees':
      case 'gas limit':
      case 'block number':
        return t('settings.successfullyCopied');
      default:
        return t('settings.successfullyCopied'); // Generic fallback
    }
  };

  // Copy message is now handled inline in the copy button onClick

  // Lookup and caches belong to this exact account, network, endpoint and hash.
  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled && scopeRef.current === scope;
    const summaryAtRead = liveSummary;
    const observationAtRead = observationRef.current.value.token;
    const fetchEnhancedDetails = async () => {
      if (!hash) return;
      const cached = txDetailsCache.get(scope);
      if (
        cached &&
        (!frameLookup || cached.fromProvider) &&
        Date.now() - cached.timestamp < CACHE_TTL &&
        ((!frameLookup && liveSummary !== undefined) ||
          cached.observationAtRead === observation.token)
      ) {
        setDetailsRead(cached);
        setIsLoadingDetails(false);
        return;
      }

      setIsLoadingDetails(true);
      setLookupFailed(false);
      try {
        let enhancedData = null;
        let fromProvider = false;
        // EntryPoint operation outcomes require the scoped RPC receipt.
        // Blockscout gettxinfo logs omit the transaction and block identity.
        // Routescan's Etherscan API has no Blockscout gettxinfo action.
        if (
          apiUrl &&
          !frameLookup &&
          !isRoutescanApiUrl(apiUrl, chainId) &&
          !isEntryPointBundle(matchingTx, entryPoint)
        ) {
          try {
            enhancedData = await controllerEmitter(
              ['wallet', 'getEvmTransactionFromAPI'],
              [hash, apiUrl]
            );
          } catch {
            // A failed or timed-out explorer read must still try the RPC.
            // The current-scope check below also applies after rejection.
          }
        }
        if (!isCurrent()) return;
        if (
          !usableLookup(enhancedData) ||
          isZkSysHistoryFrame({ chainId, type: enhancedData?.type }) ||
          isEntryPointBundle(enhancedData, entryPoint)
        ) {
          enhancedData = await controllerEmitter(
            ['wallet', 'getEvmTransactionFromProvider'],
            [hash, true]
          );
          fromProvider = true;
        }
        if (!isCurrent()) return;
        if (usableLookup(enhancedData)) {
          const read = {
            data: enhancedData,
            summaryAtRead,
            observationAtRead,
            fromProvider,
          };
          txDetailsCache.set(scope, {
            ...read,
            observation: observationRef.current.value,
            timestamp: Date.now(),
          });
          if (txDetailsCache.size > 100)
            txDetailsCache.delete(txDetailsCache.keys().next().value);
          setDetailsRead(read);
        } else {
          setLookupFailed(enhancedData !== null);
          setDetailsRead(null);
        }
      } catch (error) {
        if (isCurrent()) {
          console.error('Failed to fetch enhanced transaction details:', error);
          setLookupFailed(true);
          setDetailsRead(null);
        }
      } finally {
        if (isCurrent()) setIsLoadingDetails(false);
      }
    };
    fetchEnhancedDetails();
    return () => {
      cancelled = true;
    };
  }, [hash, scope, frameLookup, refreshSupersededRead, lookupRetry]);

  // Effect to decode transaction data when we have transaction data
  useEffect(() => {
    let cancelled = false;
    const isCurrent = () =>
      !cancelled &&
      scopeRef.current === scope &&
      decodeAttempt.current.scope === decodeScope;
    const processTransactionDecoding = async () => {
      // Check cache first
      const cached = decodedTxCache.get(decodeScope);
      const now = Date.now();

      if (cached && now - cached.timestamp < CACHE_TTL) {
        setDecodedTxData(cached.data);
        return;
      }
      if (decodeAttempt.current.failed) return;

      const currentTransaction = transactionTx;

      if (currentTransaction) {
        try {
          const mergedTx = currentTransaction;

          let decodedData: IDecodedTx | null = null;
          let completed = true;

          // Always decode transactions with input data to get full parameter details
          // This ensures we show decoded data even if transactionDisplayInfo isn't ready yet
          if (!decodeInput || decodeInput === '0x') {
            // Retained summaries intentionally omit calldata. A decoded token
            // intent still identifies a token transfer before display metadata
            // arrives; plain native summaries remain Send.
            decodedData = {
              method: localSignedCollectible
                ? 'NFT Transfer'
                : localSignedToken
                ? 'Token Transfer'
                : 'Send',
              types: [],
              inputs: [],
              names: [],
            };
          } else {
            // Always decode transactions with input data to get full details
            try {
              decodeAttempt.current.pending ??= controllerEmitter(
                ['wallet', 'decodeEvmTransactionData'],
                [mergedTx]
              ) as Promise<IDecodedTx | null>;
              decodedData = await decodeAttempt.current.pending;
            } catch (decodeError) {
              console.error('Failed to decode transaction data:', decodeError);
              completed = false;
              // Fallback based on what we know
              if (transactionDisplayInfo?.isErc20Transfer) {
                decodedData = {
                  method: transactionDisplayInfo.isNft
                    ? 'NFT Transfer'
                    : 'Token Transfer',
                  types: [],
                  inputs: [],
                  names: [],
                };
              }
            }
          }

          if (!isCurrent()) return;
          decodeAttempt.current.pending = null;
          decodeAttempt.current.failed = !completed;
          if (completed) {
            decodedTxCache.set(decodeScope, {
              data: decodedData,
              timestamp: now,
            });
            if (decodedTxCache.size > 100)
              decodedTxCache.delete(decodedTxCache.keys().next().value);
          }
          setDecodedTxData(decodedData);
        } catch (error) {
          if (isCurrent()) {
            console.error('Error decoding transaction:', error);
            decodeAttempt.current.pending = null;
            decodeAttempt.current.failed = true;
            setDecodedTxData(null);
          }
        }
      }
    };

    processTransactionDecoding();
    return () => {
      cancelled = true;
    };
  }, [
    hash,
    scope,
    decodeScope,
    localSignedToken,
    localSignedCollectible,
    matchingTx,
    enhancedDetails,
    transactionDisplayInfo,
    // controllerEmitter is omitted as it's a stable reference from useController
  ]);

  const formattedTransaction = [];

  // Removed redux dependency; rely on passed tx and enhanced details

  // Display enrichment can await token reads; discard it after the view changes.
  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled && scopeRef.current === scope;
    const getDisplayInfo = async () => {
      const baseTx = displayTransaction;
      if (!baseTx) {
        setTransactionDisplayInfo(null);
        return;
      }
      try {
        const displayInfo = await (displayContext.frame ||
        displayContext.outerPayerOnly
          ? getEvmTransactionDisplayInfo(baseTx, currency)
          : getTransactionDisplayInfo(baseTx, currency));
        if (isCurrent()) setTransactionDisplayInfo(displayInfo);
      } catch (error) {
        if (isCurrent()) {
          console.error('Failed to get transaction display info:', error);
          setTransactionDisplayInfo(null);
        }
      }
    };
    if (hash) getDisplayInfo();
    return () => {
      cancelled = true;
    };
  }, [
    hash,
    scope,
    displayTransaction,
    displayScope,
    displayContext.outerPayerOnly,
    displayContext.frame,
    currency,
  ]);

  // Build details from the available transaction (passed + enhanced)
  if (transactionTx) {
    // Provider/explorer detail DTOs add display-only fields to the activity shape.
    const txLocal: Record<string, any> = { ...transactionTx };

    txLocal.value = !!txLocal.value?.hex ? txLocal.value?.hex : txLocal.value;

    transactionTx = txLocal as any;

    const directionFrom =
      transactionDisplayInfo?.actualSender ??
      (!displayContext.isOperation &&
      (usableSummary as any)?.historySource ===
        EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer
        ? usableSummary.from
        : displayTransaction?.from);
    isTxSent =
      typeof directionFrom === 'string' &&
      directionFrom.toLowerCase() === currentAccount?.address?.toLowerCase();

    const mergedTx = { ...txLocal };
    if (displayContext.isOperation && displayTransaction) {
      mergedTx.from = displayTransaction.from;
      mergedTx.to = displayTransaction.to;
    }
    if (displayContext.isOperation) {
      // Outer receipt success does not establish an inner user operation's result.
      if (displayContext.success === undefined) delete mergedTx.success;
      else mergedTx.success = displayContext.success;
    }

    // Use the decoded transaction data for method information
    if (savedSmartAccountCancellation) {
      mergedTx.method = t('transactions.cancellation');
    } else if (decodedTxData && decodedTxData.method) {
      mergedTx.method = decodedTxData.method;
    } else if (!mergedTx.method) {
      // Fallback for backwards compatibility
      mergedTx.method =
        mergedTx.input && mergedTx.input !== '0x'
          ? 'Contract Interaction'
          : 'Send';
    }

    for (const [key, value] of Object.entries(mergedTx)) {
      if (key === 'to' && !value && displayContext.frame) continue;
      const formattedKey = camelCaseToText(key);
      const formattedBoolean = Boolean(value) ? t('send.yes') : t('send.no');

      // For ERC-20 transfers, replace the "to" field with actual recipient
      let finalValue = value;
      if (
        key === 'to' &&
        transactionDisplayInfo?.isErc20Transfer &&
        transactionDisplayInfo.actualRecipient
      ) {
        finalValue = transactionDisplayInfo.actualRecipient;
      }

      const formattedValue: any = {
        value: typeof finalValue === 'boolean' ? formattedBoolean : finalValue,
        label: formattedKey,
        canCopy: false,
      };

      // Special formatting for certain fields
      if (key === 'gasUsed' || key === 'gasLimit') {
        const asString = String(finalValue);
        const isHex = asString.startsWith('0x');
        let numeric = 0;
        try {
          numeric = isHex ? parseInt(asString, 16) : parseInt(asString, 10);
        } catch {
          numeric = NaN as unknown as number;
        }
        formattedValue.value = Number.isFinite(numeric)
          ? numeric.toLocaleString()
          : 'N/A';
      } else if (
        key === 'gasPrice' ||
        key === 'maxFeePerGas' ||
        key === 'maxPriorityFeePerGas'
      ) {
        // Normalize BigNumberish (hex or decimal) and format as Gwei
        let bigNumberish: any = finalValue as any;
        if (bigNumberish && typeof bigNumberish === 'object') {
          // ethers objects may contain hex fields
          if (typeof (bigNumberish as any).hex === 'string') {
            bigNumberish = (bigNumberish as any).hex;
          } else if (typeof (bigNumberish as any)._hex === 'string') {
            bigNumberish = (bigNumberish as any)._hex;
          }
        }
        try {
          const gwei = formatUnits(bigNumberish ?? '0', 'gwei');
          const num = Number(gwei);
          const rounded = num.toFixed(2);
          formattedValue.value = Number.isFinite(num)
            ? `${num > 0 && rounded === '0.00' ? gwei : rounded} Gwei`
            : 'N/A';
        } catch {
          formattedValue.value = 'N/A';
        }
      } else if (key === 'revertReason' && finalValue) {
        formattedValue.value = finalValue;
        formattedValue.className = 'text-brand-redDark';
      } else if (key === 'success') {
        formattedValue.value = finalValue ? 'Success' : 'Failed';
        formattedValue.className = finalValue
          ? 'text-brand-green'
          : 'text-brand-redDark';
      } else if (key === 'timestamp') {
        formattedValue.showFullValue = true;
        formattedValue.value = finalValue
          ? new Date(Number(finalValue) * 1000).toLocaleString(
              i18n?.resolvedLanguage || i18n?.language
            )
          : 'N/A';
      } else if (key === 'method' && finalValue) {
        // Apply translation for method names
        formattedValue.value = savedSmartAccountCancellation
          ? t('transactions.cancellation')
          : translateTransactionType(
              formatMethodName(String(finalValue), currency.toUpperCase(), t),
              t
            );
      }

      if (String(finalValue).length >= 20 && key !== 'image') {
        formattedValue.canCopy = true;
      }

      const isValid =
        typeof finalValue !== 'object' &&
        finalValue !== undefined &&
        finalValue !== null;

      if (isValid) formattedTransaction.push(formattedValue);
    }
  }

  // Always use enhanced labels since provider data is now normalized to same structure as API
  const labelsToUse = EnhancedEvmTxDetailsLabelsToKeep;

  // Enhance details with ENS cache for From/To where applicable
  const withEns = formattedTransaction.map((item: any) => {
    if (item?.label && typeof item.value === 'string') {
      const labelLower = String(item.label).toLowerCase();
      if (labelLower === 'from' || labelLower === 'to') {
        const addrLower = item.value.toLowerCase();
        const cached = (ensCache as any)?.[addrLower];
        if (cached?.name) {
          const name = cached.name as string;
          const short =
            name.length > 24 ? `${name.slice(0, 14)}…${name.slice(-8)}` : name;
          return {
            ...item,
            value: short,
            copyValue: item.value,
            tooltip: item.value,
          };
        }
      }
    }
    return item;
  });

  const formattedTransactionDetails = withEns
    .filter(({ label }) => labelsToUse.includes(label))
    .sort(
      (a, b) => labelsToUse.indexOf(a.label) - labelsToUse.indexOf(b.label)
    );

  const fee: ReportedFrameFee | undefined = displayContext.reportedFrameFee;
  if (fee)
    formattedTransactionDetails.push(
      {
        label: 'Fees',
        value: `${formatUnits(fee.units, 18)} ${fee.asset}`,
        showFullValue: true,
      },
      {
        label: t('transactions.feePayer'),
        value: fee.payer,
        showFullValue: true,
      }
    );

  if (transactionDisplayInfo?.actualSender) {
    if (
      transactionDisplayInfo.actualSender.toLowerCase() !==
      transactionTx?.from?.toLowerCase()
    )
      formattedTransactionDetails.push({
        label: t('transactions.methodNames.transferFrom'),
        value: transactionDisplayInfo.actualSender,
      });
    if (
      transactionDisplayInfo.actualRecipient.toLowerCase() !==
      transactionTx?.to?.toLowerCase()
    )
      formattedTransactionDetails.push({
        label: t('transactions.recipient'),
        value: transactionDisplayInfo.actualRecipient,
      });
  }

  const collectible = localTransaction?.collectibleTransfer;
  if (collectible?.chainId === String(chainId)) {
    formattedTransactionDetails.push(
      {
        label: t('transactions.tokenStandard'),
        value: collectible.tokenStandard,
      },
      { label: t('send.tokenId'), value: collectible.tokenId, canCopy: true },
      {
        label: t('transactions.replay.tokenAmount'),
        value: collectible.amountUnits,
      },
      {
        label: t('settings.contractAddress'),
        value: collectible.contractAddress,
        canCopy: true,
      },
      {
        label: t('transactions.replay.tokenRecipient'),
        value: collectible.recipient,
        canCopy: true,
      }
    );
  }

  // Handle copy actions with appropriate messages
  const handleCopy = async (value: string, label: string) => {
    if (!copyContextRef.current.active || scopeRef.current !== scope) return;
    const sequence = ++copyContextRef.current.sequence;
    const isCurrent = () =>
      copyContextRef.current.active &&
      scopeRef.current === scope &&
      copyContextRef.current.sequence === sequence;
    const copyRisk = getEvmHistoryAddressCopyRisk({
      accountAddress: currentAccount?.address || '',
      address: value,
      label,
      transaction: transactionTx,
      trustedRecipients,
    });
    if (copyRisk) {
      alert.warning(
        copyRisk.kind === 'lookalike'
          ? t('send.addressPoisoningBlocked', {
              address: copyRisk.trustedAddress,
            })
          : t('send.addressPoisoningHistoryCopyBlocked')
      );
      return;
    }

    try {
      await navigator.clipboard.writeText(value ?? '');
      if (isCurrent()) alert.info(getCopyMessage(label));
    } catch {
      if (isCurrent()) alert.error(t('transactions.copyFailed'));
    }
  };

  const awaitingDetails =
    isLoadingDetails ||
    (!transactionTx && canReadLocal && localRead === 'loading');
  const localFailed = canReadLocal && localRead === 'failed';
  if (!transactionTx && !awaitingDetails) {
    return (
      <>
        <div className="p-8 text-center">
          {lookupFailed || localFailed ? (
            <>
              <p role="alert" className="text-warning-error text-sm mb-4">
                {t('transactions.detailsUnavailable')}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (scopeRef.current !== scope) return;
                  if (localFailed) {
                    setLocalRead('loading');
                    setLocalRetry((value) => value + 1);
                  }
                  if (lookupFailed) setLookupRetry((value) => value + 1);
                }}
                className="w-full rounded-full border border-brand-royalbluemedium px-4 py-3 text-sm text-brand-white hover:bg-brand-royalblue focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royalbluemedium"
              >
                {t('receive.retry')}
              </button>
            </>
          ) : (
            <>
              <p className="text-brand-gray200 text-sm mb-4">
                {t('transactions.transactionNotFoundOrPending')}
              </p>
              <p className="text-xs text-brand-gray400">
                {t('transactions.transactionMayNotExistYet')}
              </p>
            </>
          )}
        </div>
      </>
    );
  }

  const accountAddress = currentAccount?.address?.toLowerCase();
  const hasAccountDirection =
    displayTransaction &&
    !(displayTransaction.nativeTransfers?.length > 1) &&
    ((!displayContext.frame && matchingTx) ||
      (accountAddress &&
        [
          displayTransaction?.from,
          displayTransaction?.to,
          transactionDisplayInfo?.actualSender,
          transactionDisplayInfo?.actualRecipient,
        ].some(
          (address) =>
            typeof address === 'string' &&
            address.toLowerCase() === accountAddress
        )));
  const settlement = getEvmSettlementStatus(
    displayContext.isOperation && displayContext.success === undefined
      ? {
          ...transactionTx,
          blockNumber: null,
          blockHash: null,
          confirmations: 0,
          success: undefined,
          // eslint-disable-next-line camelcase -- RPC receipt status field.
          txreceipt_status: null,
          isError: null,
        }
      : displayContext.isOperation
      ? {
          ...transactionTx,
          // eslint-disable-next-line camelcase -- RPC receipt status field.
          txreceipt_status: displayContext.success ? '1' : '0',
        }
      : transactionTx,
    chainId,
    settlementIndex
  );
  const unknownExecution =
    !displayContext.isOperation &&
    (mergedTransaction?.status === 'unknown' ||
      (displayContext.frame && !detailsRead?.fromProvider)) &&
    isTransactionInBlock(mergedTransaction);
  const isCancellation =
    savedSmartAccountCancellation ||
    hasEvmCancellationIntent(transactionTx, history, chainId);
  const directionLabel = hasAccountDirection
    ? getTxType(displayTransaction || transactionTx, isTxSent)
    : 'Transaction';
  const txType = isCancellation
    ? t('transactions.cancellation')
    : directionLabel;
  return (
    <>
      <TransactionHeader
        txType={txType}
        statusIcon={getTxStatusIcons(directionLabel, true)}
        displayInfo={displayTransaction ? transactionDisplayInfo : null}
        txStatus={
          <p
            className={`text-xs font-normal ${
              unknownExecution || displayContext.incomplete
                ? 'text-brand-gray200'
                : evmSettlementClass(settlement)
            }`}
          >
            {displayContext.incomplete
              ? `${t('transactions.eventLogs')} · ${t('settings.unavailable')}`
              : t(
                  unknownExecution
                    ? 'notifications.activityUnknown'
                    : displayContext.partialFrame && settlement === 'failed'
                    ? 'send.partiallyReverted'
                    : settlement === 'pending' &&
                      !enhancedDetails &&
                      (transactionTx as any)?.historySource ===
                        EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned
                    ? 'transactions.unconfirmed'
                    : evmSettlementLabel(settlement)
                )}
          </p>
        }
        isLoading={awaitingDetails}
      />

      <TransactionDetailsList
        details={formattedTransactionDetails}
        onCopy={handleCopy}
      />
      {displayContext.isOperation &&
        displayTransaction &&
        typeof mergedTransaction?.from === 'string' && (
          <SmartAccountFeePayer address={mergedTransaction.from} />
        )}

      {/* Display decoded transaction parameters */}
      <DecodedTransactionParams decodedData={decodedTxData} />

      {/* Display event logs */}
      {!displayContext.incomplete && (
        <TransactionEventLogs
          frame={displayContext.frameEvents}
          logs={
            Array.isArray(mergedTransaction?.logs) ? mergedTransaction.logs : []
          }
        />
      )}
    </>
  );
};
