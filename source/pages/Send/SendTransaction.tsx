import {
  snapshotPreparedEvmTransaction,
  type PreparedEvmTransaction,
} from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-envelope.js';
import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';

import {
  ApprovalType,
  canEditApprovalAmount,
  formatApprovalNftTokenId,
  formatApprovalTokenAmount,
  getApprovalAmountDisplay,
  getErc20ApprovalHeadingKey,
  getApprovalAddressValues,
  getEffectiveApprovalData,
  summarizeApproval,
} from '../../shared/approval';
import { decodeAssetTransfer } from '../../shared/assetTransfer';
import { createAssetTransferDisplay } from '../../shared/assetTransferDisplay';
import { parseErc20Decimals } from '../../shared/erc20';
import {
  evmDappFeeChoiceMatches,
  selectEvmDappFeeChoice,
  type EvmDappFeeChoice,
  type EvmDappFeeChoiceFields,
  type EvmDappFeeComparison,
} from '../../shared/evmDappFeePolicy';
import { SMART_ACCOUNT_PAYER_BUDGET_EXCEEDED } from '../../shared/smartAccountFeeQuote';
import { Button, DeviceWaitingBanner, WarningModal } from 'components/index';
import { LoadingComponent, PqSigningOverlay } from 'components/Loading';
import { ToastActionFooter } from 'components/ToastActionFooter';
import { useQueryData, useUtils } from 'hooks/index';
import { useController } from 'hooks/useController';
import store, { RootState } from 'state/store';
import { selectEnsNameToAddress } from 'state/vault/selectors';
import type { SmartAccountValidatorModule } from 'types/network';
import {
  ICustomFeeParams,
  IDecodedTx,
  IFeeState,
  ITransactionParams,
  ITxState,
  IApprovedTokenInfos,
  ICustomApprovedAllowanceAmount,
} from 'types/transactions';
import {
  declineEvmApproval,
  TRANSACTION_APPROVAL_EXPIRED,
  TRANSACTION_APPROVAL_LOADING,
} from 'utils/approvalClient';
import { convertBigNumberToString, isMaxUint256 } from 'utils/bigNumberUtils';
import { dispatchBackgroundEvent } from 'utils/browser';
import { formatMethodName } from 'utils/commonMethodSignatures';
import { handleTransactionError } from 'utils/errorHandling';
import { parseUnits, formatEther } from 'utils/ethersV6Compat';
import { BigNumber } from 'utils/ethersV6Compat';
import {
  IEvmTransactionContext,
  EVM_TRANSACTION_CONTEXT_CHANGED,
  legacyEvmNonceErrorKey,
} from 'utils/evmTransactionContext';
import { fetchGasAndDecodeFunction } from 'utils/fetchGasAndDecodeFunction';
import { ellipsis } from 'utils/format';
import { logError } from 'utils/logger';
import { clearTransactionNavigationState } from 'utils/navigationState';
import { safeBigNumber } from 'utils/safeBigNumber';
import { safeToFixed } from 'utils/safeToFixed';
import {
  getSmartAccountLocalOwnerContexts,
  signAndSubmitSmartAccountExecutions,
  isSmartAccountFeeQuoteChanged,
  SMART_ACCOUNT_FEE_QUOTE_CHANGED,
  type SmartAccountFeeOverrides,
} from 'utils/smartAccount';
import { smartAccountPendingReviewKey } from 'utils/smartAccountErrors';
import { omitTransactionObjectData } from 'utils/transactions';
import { validateTransactionDataValue } from 'utils/validateTransactionDataValue';

import {
  ApprovalDetails,
  TransactionDetailsComponent,
  TransactionDataComponent,
  TransactionHexComponent,
} from './components';
import { AssetTransferSummary } from './components/AssetTransferSummary';
import { EditApprovedAllowanceValueModal } from './EditApprovedAllowanceValueModal';
import { EditPriorityModal } from './EditPriority';
import { tabComponents, tabElements } from './mockedComponentsData/mockedTabs';
import { useAssetTransferSummaries } from './useAssetTransferSummaries';
import type { FailedDappFeeRequest } from '../../shared/dappFeeReviewError';

type GenericFeeQuote = Readonly<{
  feeComparison: EvmDappFeeComparison;
  id: string;
  maximumFeeUnits: string;
  maximumTotalUnits: string;
  transaction: PreparedEvmTransaction;
  validForMs: number;
}>;

type FeeSafetyAdjustment = {
  gasLimit?: {
    recommended: number;
    requested: number;
  };
  gasPrice?: {
    recommended: number;
    requested: number;
  };
  maxFeePerGas?: {
    recommended: number;
    requested: number;
  };
  maxPriorityFeePerGas?: {
    recommended: number;
    requested: number;
  };
};

const getApprovalWalletContextKey = (
  current: Pick<RootState, 'vault' | 'vaultGlobal'>
): string => {
  const { vault, vaultGlobal } = current;
  const { activeAccount, activeNetwork } = vault;
  const account = vault.accounts[activeAccount.type]?.[activeAccount.id];
  return JSON.stringify([
    Boolean(vault.isBitcoinBased),
    activeAccount.type,
    activeAccount.id,
    account?.address?.toLowerCase(),
    activeNetwork.chainId,
    activeNetwork.url,
    vaultGlobal.activeSlip44,
  ]);
};

export const SendTransaction = () => {
  const { controllerEmitter } = useController();
  const { t } = useTranslation();
  const { navigate, alert } = useUtils();

  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork
  );

  const { accounts, activeAccount: activeAccountMeta } = useSelector(
    (state: RootState) => state.vault
  );
  const activeAccount = accounts[activeAccountMeta.type][activeAccountMeta.id];
  const currentApprovalWalletContextKey = useSelector(
    getApprovalWalletContextKey
  );

  // when using the default routing, state will have the tx data
  // when using createPopup (DApps), the data comes from route params
  const { state }: { state: any } = useLocation();

  const { host, eventName, ...externalTx } = useQueryData();

  const isExternal = Boolean(externalTx.external);
  const [approvedContext] = useState<IEvmTransactionContext>(() => {
    const current = store.getState();
    return (
      externalTx.approvedContext ||
      state?.approvedContext || {
        account: { ...activeAccountMeta, address: activeAccount.address },
        chainId: activeNetwork.chainId,
        rpcUrl: activeNetwork.url,
        slip44: current.vaultGlobal.activeSlip44,
      }
    );
  });
  const dataTx: ITransactionParams = isExternal
    ? externalTx.tx
    : state.external
    ? state.tx
    : state.tx;

  const decodedTxData: IDecodedTx = isExternal
    ? externalTx.decodedTx
    : state.external
    ? state.decodedTx
    : state.decodedTx;

  // Extract transaction metadata
  const txMetadata = isExternal
    ? externalTx.txMetadata
    : state?.txMetadata || {};
  const [genericFeeView, setGenericFeeView] = useState<{
    key: string;
    quote: GenericFeeQuote;
  }>();
  const genericFeeRef = React.useRef(genericFeeView);
  genericFeeRef.current = genericFeeView;
  // Determine legacy transaction explicitly: honor metadata or explicit type 0x0
  const explicitType = (dataTx as any)?.type;
  const isApproval = txMetadata.isApproval || false;
  const approvalType = txMetadata.approvalType as ApprovalType | undefined;
  const tokenStandard = txMetadata.tokenStandard;
  const standardVerified = txMetadata.standardVerified === true;
  const verifiedTokenStandard = standardVerified ? tokenStandard : undefined;
  const verifiedErc20Approval =
    verifiedTokenStandard === 'ERC-20' && approvalType === 'erc20-amount';
  const approvedWalletContextKey = useMemo(
    () =>
      JSON.stringify([
        false,
        approvedContext.account.type,
        approvedContext.account.id,
        approvedContext.account.address.toLowerCase(),
        approvedContext.chainId,
        approvedContext.rpcUrl,
        approvedContext.slip44,
      ]),
    [approvedContext]
  );
  // An object identity retires metadata even when the wallet leaves and then
  // returns to the same context. Hide the old result during render, before
  // effect cleanup or a replacement metadata request can complete.
  const approvalMetadataScope = useMemo(
    () => ({
      accountAddress: activeAccount.address,
      approvalType,
      approvedContext,
      contractAddress: dataTx?.to,
      decodedTx: decodedTxData,
      eventName,
      host,
      isApproval,
      standardVerified,
      isApprovedContext:
        currentApprovalWalletContextKey === approvedWalletContextKey,
      transactionData: dataTx?.data,
      walletContextKey: currentApprovalWalletContextKey,
    }),
    [
      activeAccount.address,
      approvalType,
      approvedContext,
      dataTx?.to,
      dataTx?.data,
      decodedTxData,
      eventName,
      host,
      isApproval,
      standardVerified,
      currentApprovalWalletContextKey,
      approvedWalletContextKey,
    ]
  );
  const currentApprovalMetadataScope = React.useRef(approvalMetadataScope);
  currentApprovalMetadataScope.current = approvalMetadataScope;

  const targetedErc20ContractAddress = useMemo(() => {
    if (!dataTx?.to) return null;

    const method = String(decodedTxData?.method || '').toLowerCase();
    const normalizedTokenStandard = String(tokenStandard || '').toUpperCase();
    const isErc20Approval = isApproval && approvalType === 'erc20-amount';
    const isErc20LikeStandard = ['ERC-20', 'ERC-777', 'ERC-4626'].includes(
      normalizedTokenStandard
    );
    const isErc20LikeMethod = ['approve', 'transfer', 'transferfrom'].includes(
      method
    );

    return isErc20Approval || isErc20LikeStandard || isErc20LikeMethod
      ? dataTx.to
      : null;
  }, [
    dataTx?.to,
    decodedTxData?.method,
    tokenStandard,
    isApproval,
    approvalType,
  ]);

  const [confirmed, setConfirmed] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [closing, setClosing] = useState(false);
  const [submissionUnknown, setSubmissionUnknown] = useState(false);
  const [nonceRefreshRequired, setNonceRefreshRequired] = useState(false);
  const [nonceRefreshing, setNonceRefreshing] = useState(false);
  const approvalActionRef = React.useRef<
    'ready' | 'submitting' | 'outcome-unknown' | 'dismissed' | 'completed'
  >('ready');
  const mountedRef = React.useRef(true);
  const closeGenerationRef = React.useRef(0);
  const closeTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const [signingAuthenticator, setSigningAuthenticator] =
    useState<SmartAccountValidatorModule['id']>();
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [initialReviewError, setInitialReviewError] = useState<string>();
  const [failedFeeView, setFailedFeeView] = useState<{
    key: string;
    request: FailedDappFeeRequest;
  }>();
  const [tx, setTx] = useState<ITxState>();
  // An untyped request follows its actual quote, including legacy networks.
  const isLegacyTransaction =
    genericFeeView?.quote.transaction.type === 0 ||
    tx?.gasPrice !== undefined ||
    Boolean(txMetadata.isLegacyTx) ||
    explicitType === 0 ||
    explicitType === '0x0' ||
    dataTx.gasPrice !== undefined;
  const [fee, setFee] = useState<IFeeState>();
  const [txResponse, setTxResponse] = useState<string | null>(null);
  // An unset override follows the latest quote; re-estimation must never
  // replace a nonce the user explicitly selected (including zero).
  const [customNonce, setCustomNonce] = useState<number>();
  const [tabSelected, setTabSelected] = useState<string>(tabElements[0].id);
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const index = tabElements.findIndex((tab) => tab.id === tabSelected);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
        ? tabElements.length - 1
        : event.key === 'ArrowRight'
        ? (index + 1) % tabElements.length
        : event.key === 'ArrowLeft'
        ? (index + tabElements.length - 1) % tabElements.length
        : -1;
    if (next < 0) return;
    event.preventDefault();
    setTabSelected(tabElements[next].id);
    event.currentTarget
      .closest('[role="tablist"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  };
  // Removed unused haveError state
  const [hasTxDataError, setHasTxDataError] = useState<boolean>(false);
  const [hasGasError, setHasGasError] = useState<boolean>(false);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [valueAndCurrency, setValueAndCurrency] = useState<string>('');
  const [customFee, setCustomFee] = useState<ICustomFeeParams>({
    isCustom: false,
    gasLimit: 0,
    maxPriorityFeePerGas: 0,
    maxFeePerGas: 0,
    gasPrice: 0,
  });
  const [genericFeeChoice, setGenericFeeChoice] = useState<{
    fields: EvmDappFeeChoiceFields;
    requestKey: string;
  }>();
  const [feeSafetyAdjustment, setFeeSafetyAdjustment] =
    useState<FeeSafetyAdjustment>({});
  const [acceptedDappFeeRequest, setAcceptedDappFeeRequest] =
    useState<boolean>(false);
  const [feeRecommendationOnly, setFeeRecommendationOnly] = useState(false);
  const [feeQuoteRevision, setFeeQuoteRevision] = useState(0);
  const [feeQuoteNeedsRefresh, setFeeQuoteNeedsRefresh] = useState(false);
  const feeQuoteKeyRef = React.useRef('');
  const quotedApprovalDataRef = React.useRef<string>();

  // Approval-specific state
  const [approvalMetadata, setApprovalMetadata] = useState<{
    nftInfo?: { name?: string; tokenId?: string; tokenUri?: string };
    scope: typeof approvalMetadataScope;
    tokenInfo?: IApprovedTokenInfos;
  }>();
  const currentApprovalMetadata =
    approvalMetadataScope.isApprovedContext &&
    approvalMetadata?.scope === approvalMetadataScope
      ? approvalMetadata
      : undefined;
  const approvedTokenInfos = currentApprovalMetadata?.tokenInfo;
  const nftInfo = currentApprovalMetadata?.nftInfo;
  const [customApprovedAllowanceAmount, setCustomApprovedAllowanceAmount] =
    useState<ICustomApprovedAllowanceAmount>({
      isCustom: false,
      defaultAllowanceValue: '0',
      customAllowanceValue: null,
    });
  const [openEditAllowanceModal, setOpenEditAllowanceModal] =
    useState<boolean>(false);

  // Contract warning state
  const [showContractWarning, setShowContractWarning] =
    useState<boolean>(false);
  const [isCheckingContract, setIsCheckingContract] = useState<boolean>(false);
  const [hasCheckedContract, setHasCheckedContract] = useState<boolean>(false);

  const editingDisabled =
    loading ||
    closing ||
    confirmed ||
    submissionUnknown ||
    nonceRefreshRequired;
  const editingDisabledRef = React.useRef(editingDisabled);
  editingDisabledRef.current = editingDisabled;
  // A previously rendered editor can still finish validation after Confirm.
  // Check the live action as well as disabling controls in the next render.
  const canEditTransaction = () =>
    mountedRef.current &&
    approvalActionRef.current === 'ready' &&
    !editingDisabledRef.current;
  const updateCustomFee: typeof setCustomFee = (value) => {
    if (canEditTransaction()) {
      setGenericFeeChoice(undefined);
      setCustomFee(value);
    }
  };
  const updateCustomNonce: typeof setCustomNonce = (value) => {
    if (canEditTransaction()) setCustomNonce(value);
  };
  const updateFeeEditorOpen: typeof setIsOpen = (value) => {
    if (canEditTransaction()) setIsOpen(value);
  };

  const formattedValueAndCurrency = useMemo(() => {
    if (!tx?.value) return `0 ${activeNetwork.currency?.toUpperCase()}`;

    try {
      // Use formatEther to properly handle wei values without precision loss
      const ethValue = formatEther(
        BigNumber.isBigNumber(tx.value) ? tx.value : BigNumber.from(tx.value)
      );
      return `${ethValue.replace(
        /\.0$/,
        ''
      )} ${activeNetwork.currency?.toUpperCase()}`;
    } catch (error) {
      console.error('Error formatting value:', error);
      return `0 ${activeNetwork.currency?.toUpperCase()}`;
    }
  }, [tx?.value, activeNetwork.currency]);

  const omitTransactionObject = omitTransactionObjectData(dataTx, ['type']);
  const hasDappFeeSafetyAdjustment = useMemo(
    () =>
      Boolean(
        feeSafetyAdjustment.gasLimit ||
          feeSafetyAdjustment.gasPrice ||
          feeSafetyAdjustment.maxFeePerGas ||
          feeSafetyAdjustment.maxPriorityFeePerGas
      ),
    [feeSafetyAdjustment]
  );

  const isCurrentFeeBelowEstimate = useMemo(() => {
    if (!customFee.isCustom || !fee) {
      return false;
    }

    if (
      customFee.gasLimit > 0 &&
      fee.gasLimit > 0 &&
      customFee.gasLimit < fee.gasLimit
    ) {
      return true;
    }

    if (isLegacyTransaction) {
      return Boolean(
        fee.gasPrice !== null &&
          fee.gasPrice !== undefined &&
          customFee.gasPrice !== null &&
          customFee.gasPrice !== undefined &&
          customFee.gasPrice >= 0 &&
          customFee.gasPrice < fee.gasPrice
      );
    }

    return (
      (customFee.maxFeePerGas >= 0 &&
        fee.maxFeePerGas > 0 &&
        customFee.maxFeePerGas < fee.maxFeePerGas) ||
      (customFee.maxPriorityFeePerGas >= 0 &&
        fee.maxPriorityFeePerGas > 0 &&
        customFee.maxPriorityFeePerGas < fee.maxPriorityFeePerGas)
    );
  }, [customFee, fee, isLegacyTransaction]);

  const applyGenericFeeChoice = (choice: EvmDappFeeChoice) => {
    const current = genericFeeView;
    if (
      !canEditTransaction() ||
      !current ||
      current !== genericFeeRef.current ||
      current.key !== genericFeeKeyRef.current
    )
      return;
    setGenericFeeChoice({
      requestKey: genericFeeRequestKey,
      fields: selectEvmDappFeeChoice(
        current.quote.transaction,
        current.quote.feeComparison,
        choice
      ),
    });
  };

  const handleUseDappFeeRequest = () => {
    if (!canEditTransaction() || !fee) return;
    if (!activeAccount.isSmartAccount) {
      applyGenericFeeChoice('dapp');
      return;
    }

    if (isLegacyTransaction) {
      setCustomFee({
        isCustom: true,
        gasLimit: feeSafetyAdjustment.gasLimit?.requested || fee.gasLimit,
        gasPrice: feeSafetyAdjustment.gasPrice?.requested ?? fee.gasPrice ?? 0,
        maxFeePerGas: 0,
        maxPriorityFeePerGas: 0,
      });
    } else {
      const requestedGasPrice = feeSafetyAdjustment.gasPrice?.requested;
      const requestedMaxFee =
        feeSafetyAdjustment.maxFeePerGas?.requested ??
        requestedGasPrice ??
        fee.maxFeePerGas;
      const requestedPriorityFee =
        feeSafetyAdjustment.maxPriorityFeePerGas?.requested ??
        requestedGasPrice ??
        Math.min(fee.maxPriorityFeePerGas, requestedMaxFee);
      setCustomFee({
        isCustom: true,
        gasLimit: feeSafetyAdjustment.gasLimit?.requested || fee.gasLimit,
        maxFeePerGas: requestedMaxFee,
        maxPriorityFeePerGas: Math.min(requestedPriorityFee, requestedMaxFee),
        gasPrice: 0,
      });
    }

    setAcceptedDappFeeRequest(true);
  };

  const handleUseNetworkFeeSuggestion = () => {
    if (!canEditTransaction() || !fee) return;
    if (!activeAccount.isSmartAccount) {
      applyGenericFeeChoice('network');
      return;
    }
    setCustomFee({
      isCustom: true,
      gasLimit: feeSafetyAdjustment.gasLimit?.recommended ?? fee.gasLimit,
      gasPrice: isLegacyTransaction
        ? feeSafetyAdjustment.gasPrice?.recommended ?? fee.gasPrice ?? 0
        : 0,
      maxFeePerGas: isLegacyTransaction
        ? 0
        : feeSafetyAdjustment.maxFeePerGas?.recommended ?? fee.maxFeePerGas,
      maxPriorityFeePerGas: isLegacyTransaction
        ? 0
        : feeSafetyAdjustment.maxPriorityFeePerGas?.recommended ??
          fee.maxPriorityFeePerGas,
    });
    setAcceptedDappFeeRequest(true);
  };

  // Raw input 'to' (could be ENS or address)
  const toRaw = String(dataTx?.to || '');

  // Memoize the validated transaction to prevent unnecessary re-renders
  const validatedDataTxWithoutType = useMemo(
    () => ({
      ...omitTransactionObject,
      type: dataTx.type,
      data: validateTransactionDataValue(dataTx.data),
    }),
    // Use stable dependencies
    [
      dataTx.from,
      dataTx.to,
      dataTx.value,
      dataTx.data,
      dataTx.gas,
      dataTx.gasLimit,
      dataTx.maxFeePerGas,
      dataTx.maxPriorityFeePerGas,
      dataTx.type,
      dataTx.nonce,
      dataTx.accessList,
    ]
  );

  // ENS handling: resolution
  const nameToAddress = useSelector(selectEnsNameToAddress);
  const [resolvedTo, setResolvedTo] = useState<string | null>(
    toRaw.toLowerCase().endsWith('.eth') ? null : toRaw
  );
  // Track ENS resolution failure to avoid indefinite spinner and inform the user
  const [ensResolutionFailed, setEnsResolutionFailed] =
    useState<boolean>(false);

  // Effective address for provider calls (never pass ENS to provider)
  const toAddressForProvider = useMemo(
    () => (toRaw.startsWith('0x') ? toRaw : resolvedTo || ''),
    [toRaw, resolvedTo]
  );

  const effectiveApprovalData = useMemo(
    () =>
      getEffectiveApprovalData({
        approvalType,
        customAmount: customApprovedAllowanceAmount.customAllowanceValue,
        data: validatedDataTxWithoutType.data,
        decimals: approvedTokenInfos?.tokenDecimals,
        decodedTx: decodedTxData,
        isCustom: isApproval && customApprovedAllowanceAmount.isCustom,
        tokenStandard: verifiedTokenStandard,
      }),
    [
      approvalType,
      customApprovedAllowanceAmount.customAllowanceValue,
      customApprovedAllowanceAmount.isCustom,
      validatedDataTxWithoutType.data,
      approvedTokenInfos?.tokenDecimals,
      decodedTxData,
      isApproval,
      verifiedTokenStandard,
    ]
  );
  const hasInvalidCustomAllowance = !effectiveApprovalData;
  const hasCurrentApprovalDataQuote =
    !isApproval ||
    (Boolean(effectiveApprovalData) &&
      quotedApprovalDataRef.current === effectiveApprovalData?.data);

  // Clone tx for estimation with resolved address
  const txForEstimation = useMemo(
    () =>
      ({
        ...validatedDataTxWithoutType,
        data: effectiveApprovalData?.data,
        to: toAddressForProvider || undefined,
      } as ITransactionParams),
    [validatedDataTxWithoutType, toAddressForProvider, effectiveApprovalData]
  );
  const isSmartAccountApproval = Boolean(activeAccount.isSmartAccount);
  const hasGenericSoftwareAdmission =
    !isSmartAccountApproval &&
    !activeAccount.isLedgerWallet &&
    !activeAccount.isTrezorWallet;
  const genericFeeRequestKey = JSON.stringify([
    approvedContext,
    currentApprovalWalletContextKey,
    txForEstimation,
    customFee,
    customNonce,
  ]);
  useEffect(() => {
    setGenericFeeChoice(undefined);
  }, [genericFeeRequestKey]);
  const currentGenericFeeChoice =
    genericFeeChoice?.requestKey === genericFeeRequestKey
      ? genericFeeChoice.fields
      : undefined;
  const genericFeeKey = JSON.stringify([
    genericFeeRequestKey,
    currentGenericFeeChoice,
  ]);
  const genericFeeKeyRef = React.useRef(genericFeeKey);
  genericFeeKeyRef.current = genericFeeKey;
  const hasCurrentGenericFee =
    isSmartAccountApproval ||
    Boolean(genericFeeView && genericFeeView.key === genericFeeKey);
  const transferTransaction =
    !isSmartAccountApproval && genericFeeView?.key === genericFeeKey
      ? genericFeeView.quote.transaction
      : txForEstimation;
  const [assetTransfer] = useAssetTransferSummaries(
    [{ to: transferTransaction.to, data: transferTransaction.data }],
    approvedContext,
    JSON.stringify([host, eventName, isExternal])
  );

  const smartAccountFeeOverrides = useMemo<
    SmartAccountFeeOverrides | undefined
  >(() => {
    if (!isSmartAccountApproval || !customFee.isCustom) return undefined;
    try {
      return isLegacyTransaction
        ? {
            gasPrice: parseUnits(safeToFixed(customFee.gasPrice), 9).toString(),
          }
        : {
            maxFeePerGas: parseUnits(
              safeToFixed(customFee.maxFeePerGas),
              9
            ).toString(),
            maxPriorityFeePerGas: parseUnits(
              safeToFixed(customFee.maxPriorityFeePerGas),
              9
            ).toString(),
          };
    } catch {
      return undefined;
    }
  }, [
    isSmartAccountApproval,
    customFee.isCustom,
    customFee.gasPrice,
    customFee.maxFeePerGas,
    customFee.maxPriorityFeePerGas,
    isLegacyTransaction,
  ]);
  const smartAccountQuoteKey = useMemo(
    () =>
      !isSmartAccountApproval
        ? ''
        : JSON.stringify([
            activeAccountMeta.type,
            activeAccountMeta.id,
            activeAccount.address,
            activeNetwork.chainId,
            activeNetwork.url,
            txForEstimation,
            smartAccountFeeOverrides,
            customApprovedAllowanceAmount,
          ]),
    [
      isSmartAccountApproval,
      activeAccountMeta.type,
      activeAccountMeta.id,
      activeAccount.address,
      activeNetwork.chainId,
      activeNetwork.url,
      txForEstimation,
      smartAccountFeeOverrides,
      customApprovedAllowanceAmount,
    ]
  );
  const currentSmartAccountQuoteKeyRef = React.useRef(smartAccountQuoteKey);
  currentSmartAccountQuoteKeyRef.current = smartAccountQuoteKey;
  const hasCurrentSmartAccountFeeQuote =
    !isSmartAccountApproval ||
    (Boolean(fee?.smartAccountFeeQuote?.payerBudget) &&
      feeQuoteKeyRef.current === smartAccountQuoteKey &&
      !feeQuoteNeedsRefresh);
  // Reverse cache name->address

  // Lazy resolve if ENS name
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const isEns = toRaw.toLowerCase().endsWith('.eth');
      if (!isEns) return;
      const cached = nameToAddress[toRaw.toLowerCase()];
      if (cached) {
        if (!cancelled) setResolvedTo(cached);
        return;
      }
      try {
        const addr = (await controllerEmitter(
          ['wallet', 'resolveEns'],
          [toRaw]
        )) as string | null;
        if (!cancelled) {
          setResolvedTo(addr || null);
          if (!addr) {
            // Mark failure and stop initial spinner so UI can render an error state
            setEnsResolutionFailed(true);
            setInitialLoading(false);
          }
        }
      } catch {
        if (!cancelled) {
          setResolvedTo(null);
          setEnsResolutionFailed(true);
          setInitialLoading(false);
        }
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [toRaw, nameToAddress]);

  const approvalDetails = useMemo(
    () =>
      getApprovalAddressValues(
        decodedTxData,
        resolvedTo || toRaw,
        approvalType
      ),
    [decodedTxData, resolvedTo, toRaw, approvalType]
  );
  const hasInvalidApprovalDetails = isApproval && !approvalDetails.isValid;
  const canEditCurrentApproval = canEditApprovalAmount(
    approvalType,
    decodedTxData?.method,
    verifiedTokenStandard
  );
  const rawApprovalAmount =
    approvalType === 'erc20-amount'
      ? convertBigNumberToString(decodedTxData?.inputs?.[1])
      : '';
  const formattedApprovalAmount = useMemo(() => {
    if (approvalType !== 'erc20-amount' || !rawApprovalAmount) {
      return undefined;
    }

    if (
      !verifiedErc20Approval ||
      approvedTokenInfos?.tokenDecimals === undefined
    ) {
      return rawApprovalAmount;
    }

    try {
      return formatApprovalTokenAmount(
        decodedTxData?.inputs?.[1],
        approvedTokenInfos.tokenDecimals
      );
    } catch {
      return rawApprovalAmount;
    }
  }, [
    approvalType,
    verifiedErc20Approval,
    rawApprovalAmount,
    approvedTokenInfos?.tokenDecimals,
    decodedTxData?.inputs,
  ]);
  const { amount: displayedApprovalAmount, isUnlimited: isUnlimitedApproval } =
    getApprovalAmountDisplay({
      canEdit: canEditCurrentApproval,
      customAmount: customApprovedAllowanceAmount.customAllowanceValue,
      formattedAmount: formattedApprovalAmount,
      isCustom: customApprovedAllowanceAmount.isCustom,
      isEffectiveUnlimited:
        verifiedErc20Approval &&
        effectiveApprovalData?.decodedTx?.method === 'approve' &&
        isMaxUint256(
          convertBigNumberToString(effectiveApprovalData.decodedTx.inputs?.[1])
        ),
    });

  const invalidatePendingClose = () => {
    closeGenerationRef.current += 1;
    if (closeTimeoutRef.current !== null) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  };

  const scheduleErrorClose = (delay: number, generation: number) => {
    if (
      !mountedRef.current ||
      generation !== closeGenerationRef.current ||
      approvalActionRef.current === 'dismissed' ||
      approvalActionRef.current === 'completed'
    )
      return;
    if (closeTimeoutRef.current !== null) clearTimeout(closeTimeoutRef.current);
    const timeout = setTimeout(async () => {
      if (
        !mountedRef.current ||
        generation !== closeGenerationRef.current ||
        closeTimeoutRef.current !== timeout ||
        !['ready', 'outcome-unknown'].includes(approvalActionRef.current)
      )
        return;
      approvalActionRef.current = 'dismissed';
      closeTimeoutRef.current = null;
      setClosing(true);
      try {
        await clearTransactionNavigationState();
      } catch (error) {
        console.error(
          '[SendTransaction] Failed to clear navigation state on error close:',
          error
        );
      } finally {
        if (mountedRef.current && generation === closeGenerationRef.current)
          window.close();
      }
    }, delay);
    closeTimeoutRef.current = timeout;
    return timeout;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      invalidatePendingClose();
    };
  }, []);

  const refreshAutomaticNonce = (generation: number) => {
    if (!mountedRef.current || generation !== closeGenerationRef.current)
      return;
    setNonceRefreshRequired(true);
    setNonceRefreshing(true);
    setFeeQuoteRevision((revision) => revision + 1);
  };

  const submitTransaction = async (generation: number) => {
    if (!hasCurrentApprovalDataQuote) return;
    if (!hasCurrentSmartAccountFeeQuote) {
      alert.error(t('send.smartAccountFeeQuoteChanged'));
      return;
    }
    const current = store.getState();
    const account =
      current.vault.accounts[current.vault.activeAccount.type]?.[
        current.vault.activeAccount.id
      ];
    if (
      current.vault.isBitcoinBased ||
      current.vault.activeNetwork.chainId !== approvedContext.chainId ||
      current.vault.activeNetwork.url !== approvedContext.rpcUrl ||
      current.vaultGlobal.activeSlip44 !== approvedContext.slip44 ||
      current.vault.activeAccount.id !== approvedContext.account.id ||
      current.vault.activeAccount.type !== approvedContext.account.type ||
      account?.address?.toLowerCase() !==
        approvedContext.account.address.toLowerCase()
    ) {
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    }
    if (hasInvalidApprovalDetails || hasInvalidCustomAllowance) {
      alert.error(t('send.invalidApprovalDetails'));
      return;
    }
    if (activeAccount.isSmartAccount && !activeAccount.smartAccount) {
      alert.error(t('send.cantCompleteTxs'));
      return;
    }

    // Admission validates dapp requests; contain stale/direct navigation too.
    // Never display/send a default zero for a malformed requested amount.
    let requestedValue: BigNumber;
    try {
      requestedValue = BigNumber.from(dataTx?.value ?? 0);
      if (requestedValue.lt(0)) throw new Error('Invalid transaction value');
    } catch {
      setHasTxDataError(true);
      alert.error(t('send.txWillFail'));
      return;
    }
    if (
      !isLegacyTransaction &&
      customFee.isCustom &&
      (customFee.maxFeePerGas <= 0 ||
        customFee.maxPriorityFeePerGas < 0 ||
        customFee.maxPriorityFeePerGas > customFee.maxFeePerGas)
    ) {
      alert.error(t('send.invalidFeeRate'));
      return;
    }
    setSigningAuthenticator(undefined);
    setLoading(true);

    let balance = Number(activeAccount?.balances?.ethereum || 0);

    if (!hasGenericSoftwareAdmission) {
      try {
        const refreshedBalance = (await controllerEmitter(
          ['wallet', 'refreshActiveAccountBalances'],
          [{ includeAssets: false }]
        )) as { nativeBalance: string };
        balance = Number(refreshedBalance.nativeBalance || 0);
      } catch (error) {
        console.error('Failed to refresh balance before sending:', error);
      }
    }

    const canUsePasskeyGasPayer =
      activeAccount?.isSmartAccount && requestedValue.isZero();

    if (
      activeAccount &&
      (genericFeeView || balance > 0 || canUsePasskeyGasPayer)
    ) {
      // Use the same bytes already shown in Data/Hex and used for the fee
      // quote. NFT approvals and unedited transactions retain their input.
      const txToSend =
        isApproval && customApprovedAllowanceAmount.isCustom
          ? { ...tx, data: effectiveApprovalData.data }
          : tx;

      let submissionRequested = false;
      try {
        let response;
        const isPasskeyAccount = Boolean(
          activeAccount.isSmartAccount && activeAccount.smartAccount
        );
        if (isPasskeyAccount) {
          const approvedQuoteKey = smartAccountQuoteKey;
          const assertApprovedQuoteCurrent = () => {
            if (
              !mountedRef.current ||
              generation !== closeGenerationRef.current ||
              currentSmartAccountQuoteKeyRef.current !== approvedQuoteKey
            )
              throw Object.assign(new Error(EVM_TRANSACTION_CONTEXT_CHANGED), {
                transactionNotBroadcast: true,
              });
          };
          const candidateTo =
            resolvedTo || (toRaw.startsWith('0x') ? toRaw : undefined);
          if (!candidateTo) {
            alert.error(t('send.smartAccountContractDeploymentUnsupported'));
            setLoading(false);
            return;
          }

          const passkeyTxValue = txToSend.value
            ? safeBigNumber(
                txToSend.value,
                '0x0',
                'transaction value'
              ).toHexString()
            : '0x0';
          response = await signAndSubmitSmartAccountExecutions({
            accountAddress: activeAccount.address,
            accountId: activeAccount.id,
            authenticatorContexts: getSmartAccountLocalOwnerContexts({
              accounts,
              controllerEmitter,
            }),
            controllerEmitter: (
              methods,
              params,
              timeout,
              retryConnection,
              options
            ) => {
              if (
                methods.length === 2 &&
                methods[0] === 'wallet' &&
                methods[1] === 'submitSmartAccountExecution'
              )
                submissionRequested = true;
              return controllerEmitter(
                methods as Parameters<typeof controllerEmitter>[0],
                params,
                timeout,
                retryConnection,
                options
              );
            },
            executions: [
              {
                target: candidateTo,
                value: passkeyTxValue,
                data: validateTransactionDataValue(txToSend.data),
              },
            ],
            feeOverrides: fee!.smartAccountFeeOverrides,
            approvedFeeQuote: fee!.smartAccountFeeQuote!,
            onBeforeAuthentication: assertApprovedQuoteCurrent,
            expectedContext: approvedContext,
            onPrepared: assertApprovedQuoteCurrent,
            onBeforeSubmit: async () => assertApprovedQuoteCurrent(),
            onAuthenticatorSigningResolved: () =>
              setSigningAuthenticator(undefined),
            onAuthenticatorSigningStarted: setSigningAuthenticator,
            smartAccount: activeAccount.smartAccount,
          });
        } else {
          const prepared = genericFeeView;
          if (
            !prepared ||
            prepared !== genericFeeRef.current ||
            prepared.key !== genericFeeKeyRef.current
          )
            throw new Error('REVIEW_REQUIRED');
          submissionRequested = true;
          response = await controllerEmitter(
            ['wallet', 'sendAndSaveEthTransaction'],
            [
              prepared.quote.transaction,
              prepared.quote.transaction.type === 0,
              undefined,
              undefined,
              {
                expectedContext: approvedContext,
                genericReviewId: prepared.quote.id,
              },
            ],
            activeAccount.isTrezorWallet || activeAccount.isLedgerWallet
              ? 300000
              : 10000
          );
        }

        if (!mountedRef.current || generation !== closeGenerationRef.current)
          return response.hash;
        invalidatePendingClose();
        approvalActionRef.current = 'completed';
        setConfirmed(true);

        // Store the response data for dispatch later
        if (isExternal) {
          setTxResponse(response.hash);
        }
        // Don't set loading to false here - let the navigation effect handle it
        return response.hash;
      } catch (error: any) {
        if (
          activeAccount.isSmartAccount &&
          submissionRequested &&
          error?.code === 4001 &&
          error?.transactionNotBroadcast === true &&
          mountedRef.current &&
          generation === closeGenerationRef.current
        )
          setFeeQuoteNeedsRefresh(true);
        if (
          !activeAccount.isSmartAccount &&
          error?.transactionNotBroadcast === true
        ) {
          if (!mountedRef.current || generation !== closeGenerationRef.current)
            return error;
          setGenericFeeView(undefined);
          setFeeQuoteNeedsRefresh(true);
          setLoading(false);
          if (
            !handleTransactionError(
              error,
              alert,
              t,
              activeAccount,
              activeNetwork
            )
          )
            alert.error(t('send.unableToCalculateFees'));
          if (
            isExternal &&
            dataTx.nonce === undefined &&
            customNonce === undefined
          )
            refreshAutomaticNonce(generation);
          else setFeeQuoteRevision((revision) => revision + 1);
          return error;
        }
        if (
          error?.message === SMART_ACCOUNT_FEE_QUOTE_CHANGED &&
          submissionRequested
        )
          error = Object.assign(new Error(error.message), error, {
            transactionNotBroadcast: false,
          });
        if (isSmartAccountFeeQuoteChanged(error) && !submissionRequested) {
          if (mountedRef.current && generation === closeGenerationRef.current) {
            setFeeQuoteNeedsRefresh(true);
            setLoading(false);
            alert.error(t('send.smartAccountFeeQuoteChanged'));
          }
          return error;
        }
        // A local controller timeout does not cancel the background send.
        // Keep the attempt consumed unless the background explicitly proved
        // that it failed before any broadcast attempt.
        const outcomeUnknown =
          submissionRequested && error?.transactionNotBroadcast !== true;
        if (outcomeUnknown) {
          if (!mountedRef.current || generation !== closeGenerationRef.current)
            return error;
          approvalActionRef.current = 'outcome-unknown';
          setSubmissionUnknown(true);
          setLoading(false);
        }
        // An ambiguous response can carry a cancellation-like error message.
        // Only show specific failure feedback once submission is ruled out.
        if (
          !outcomeUnknown &&
          handleTransactionError(error, alert, t, activeAccount, activeNetwork)
        ) {
          setLoading(false);
          return;
        }

        // For all other unhandled errors, show generic message
        logError('error', 'Transaction', error);
        alert.error(
          t(
            outcomeUnknown
              ? 'transactions.replay.unknown'
              : error?.message === SMART_ACCOUNT_PAYER_BUDGET_EXCEEDED
              ? 'send.smartAccountPayerFeeExceeded'
              : error?.message === EVM_TRANSACTION_CONTEXT_CHANGED
              ? 'transactions.psbtSigningContextChanged'
              : 'send.cantCompleteTxs'
          )
        );

        if (isExternal) {
          if (!mountedRef.current || generation !== closeGenerationRef.current)
            return error;
          await clearTransactionNavigationState();
          scheduleErrorClose(4000, generation);
        } else {
          setLoading(false);
        }
        return error;
      } finally {
        setSigningAuthenticator(undefined);
      }
    } else {
      setLoading(false);
      alert.error(t('send.enoughFunds'));
      if (isExternal) {
        if (!mountedRef.current || generation !== closeGenerationRef.current)
          return;
        await clearTransactionNavigationState();
        scheduleErrorClose(2000, generation);
      }
    }
  };

  const handleConfirm = async () => {
    if (
      !mountedRef.current ||
      initialLoading ||
      initialReviewError ||
      !hasCurrentGenericFee ||
      nonceRefreshRequired ||
      approvalActionRef.current !== 'ready'
    )
      return;
    invalidatePendingClose();
    const generation = closeGenerationRef.current;
    approvalActionRef.current = 'submitting';
    setIsOpen(false);
    setOpenEditAllowanceModal(false);
    try {
      return await submitTransaction(generation);
    } catch (error: any) {
      // Preparation/cleanup failures must also settle the UI without an
      // uncaught promise or permanently disabling cancellation.
      if (mountedRef.current && generation === closeGenerationRef.current) {
        setLoading(false);
        setSigningAuthenticator(undefined);
        logError('preparation failed', 'Transaction', error);
        alert.error(
          t(
            error?.message === EVM_TRANSACTION_CONTEXT_CHANGED
              ? 'transactions.psbtSigningContextChanged'
              : 'send.cantCompleteTxs'
          )
        );
      }
    } finally {
      if (approvalActionRef.current === 'submitting')
        approvalActionRef.current = 'ready';
    }
  };

  const handleCancel = async () => {
    if (
      !mountedRef.current ||
      !['ready', 'outcome-unknown'].includes(approvalActionRef.current)
    )
      return;
    const explicitlyDeclined =
      isExternal &&
      approvalActionRef.current === 'ready' &&
      initialReviewError !== 'app.approvalExpired';
    invalidatePendingClose();
    const generation = closeGenerationRef.current;
    approvalActionRef.current = 'dismissed';
    setClosing(true);
    try {
      await clearTransactionNavigationState();
    } catch (error) {
      console.error(
        '[SendTransaction] Failed to clear navigation state on cancel:',
        error
      );
    } finally {
      if (mountedRef.current && generation === closeGenerationRef.current) {
        if (isExternal) {
          if (explicitlyDeclined)
            await declineEvmApproval(`${eventName}.${host}`);
          if (mountedRef.current && generation === closeGenerationRef.current)
            window.close();
        } else navigate('/home');
      }
    }
  };

  useEffect(() => {
    const abortController = new AbortController();
    let isMounted = true;
    const generation = closeGenerationRef.current;
    let preparationRetry: ReturnType<typeof setTimeout> | undefined;
    let didRetryPreparation = false;
    let feeErrorCloseTimeout: ReturnType<typeof setTimeout> | null = null;
    const preparationIsCurrent = () =>
      isMounted &&
      mountedRef.current &&
      approvalActionRef.current !== 'dismissed' &&
      approvalActionRef.current !== 'completed';

    const getGasAndFunction = async () => {
      if (!preparationIsCurrent()) return;
      try {
        if (hasInvalidCustomAllowance) {
          if (isMounted) setInitialLoading(false);
          return;
        }
        if (isSmartAccountApproval) setInitialLoading(true);
        // If ENS input and not resolved yet, don't call provider
        if (!toAddressForProvider && toRaw.toLowerCase().endsWith('.eth')) {
          return; // wait until resolvedTo is ready
        }
        if (!hasGenericSoftwareAdmission)
          await controllerEmitter(
            ['wallet', 'refreshActiveAccountBalances'],
            [
              {
                includeAssets: false,
                targetEvmTokenContractAddress: targetedErc20ContractAddress,
              },
            ]
          );
        if (
          isSmartAccountApproval &&
          customFee.isCustom &&
          !smartAccountFeeOverrides
        )
          throw new Error('Invalid smart account fee override');
        if (!isSmartAccountApproval) {
          if (!preparationIsCurrent()) return;
          setGenericFeeView(undefined);
          const nonce = customNonce ?? dataTx.nonce;
          if (customNonce !== undefined || dataTx.nonce !== undefined)
            await controllerEmitter(
              ['wallet', 'authorizeDappManualNonce'],
              [nonce]
            );
          if (!preparationIsCurrent()) return;
          const custom = customFee.isCustom
            ? {
                gasLimit:
                  customFee.gasLimit > 0
                    ? `0x${BigInt(customFee.gasLimit).toString(16)}`
                    : undefined,
                ...(isLegacyTransaction
                  ? {
                      gasPrice: parseUnits(
                        safeToFixed(customFee.gasPrice),
                        9
                      ).toHexString(),
                    }
                  : {
                      maxFeePerGas: parseUnits(
                        safeToFixed(customFee.maxFeePerGas),
                        9
                      ).toHexString(),
                      maxPriorityFeePerGas: parseUnits(
                        safeToFixed(customFee.maxPriorityFeePerGas),
                        9
                      ).toHexString(),
                    }),
              }
            : {};
          const request = {
            ...txForEstimation,
            ...custom,
            ...currentGenericFeeChoice,
            nonce,
            from: approvedContext.account.address,
            chainId: approvedContext.chainId,
          };
          if (
            (customFee.isCustom && customFee.gasLimit > 0) ||
            currentGenericFeeChoice
          )
            delete request.gas;
          const quote = (await controllerEmitter(
            ['wallet', 'reviewDappEvmFee'],
            [request]
          )) as GenericFeeQuote;
          const prepared = Object.freeze({
            ...quote,
            transaction: snapshotPreparedEvmTransaction(quote.transaction),
          });
          if (
            !preparationIsCurrent() ||
            genericFeeKeyRef.current !== genericFeeKey
          ) {
            void controllerEmitter(
              ['wallet', 'discardNativeEvmFeeReview'],
              [prepared.id]
            ).catch(() => undefined);
            return;
          }
          if (
            !Number.isSafeInteger(prepared.validForMs) ||
            prepared.validForMs <= 0 ||
            prepared.validForMs > 90_000
          )
            throw new Error('Invalid fee review lifetime');
          const transaction = prepared.transaction;
          const legacy = transaction.type === 0;
          const gasPrice = legacy
            ? Number(
                formatEther(
                  BigNumber.from(transaction.gasPrice).mul(1_000_000_000)
                )
              )
            : 0;
          setGenericFeeView({ key: genericFeeKey, quote: prepared });
          setTx({
            ...transaction,
            chainId: Number(transaction.chainId),
            nonce: Number(transaction.nonce),
            to: transaction.to ?? undefined,
            gasLimit: BigNumber.from(transaction.gasLimit),
            value: BigNumber.from(transaction.value),
            ...(legacy
              ? {
                  gasPrice: BigNumber.from(transaction.gasPrice),
                  maxFeePerGas: undefined,
                  maxPriorityFeePerGas: undefined,
                }
              : {
                  maxFeePerGas: BigNumber.from(transaction.maxFeePerGas),
                  maxPriorityFeePerGas: BigNumber.from(
                    transaction.maxPriorityFeePerGas
                  ),
                }),
          });
          setFee({
            baseFee: 0,
            gasLimit: Number(transaction.gasLimit),
            ...(legacy ? { gasPrice } : {}),
            maxFeePerGas: legacy
              ? 0
              : Number(
                  formatEther(
                    BigNumber.from(transaction.maxFeePerGas).mul(1_000_000_000)
                  )
                ),
            maxPriorityFeePerGas: legacy
              ? 0
              : Number(
                  formatEther(
                    BigNumber.from(transaction.maxPriorityFeePerGas).mul(
                      1_000_000_000
                    )
                  )
                ),
          });
          const comparison = prepared.feeComparison;
          const display = (
            value: { recommended: string; requested: string } | undefined,
            divisor: number
          ) =>
            value && {
              requested: Number(value.requested) / divisor,
              recommended: Number(value.recommended) / divisor,
            };
          // Display numbers never become fee-choice inputs; those retain exact base units.
          setFeeSafetyAdjustment({
            gasLimit: display(comparison.gasLimit, 1),
            gasPrice: display(comparison.gasPrice, 1e9),
            maxFeePerGas: display(comparison.maxFeePerGas, 1e9),
            maxPriorityFeePerGas: display(comparison.maxPriorityFeePerGas, 1e9),
          });
          setAcceptedDappFeeRequest(
            Boolean(
              currentGenericFeeChoice &&
                evmDappFeeChoiceMatches(transaction, currentGenericFeeChoice)
            )
          );
          setFeeRecommendationOnly(comparison.recommendationOnly);
          quotedApprovalDataRef.current = txForEstimation.data;
          setHasGasError(false);
          setHasTxDataError(false);
          setFeeQuoteNeedsRefresh(false);
          setFailedFeeView(undefined);
          setInitialReviewError(undefined);
          setInitialLoading(false);
          setNonceRefreshRequired(false);
          setNonceRefreshing(false);
          const expire = setTimeout(() => {
            if (!isMounted || genericFeeRef.current?.quote.id !== prepared.id)
              return;
            setGenericFeeView(undefined);
            setFeeQuoteNeedsRefresh(true);
          }, prepared.validForMs);
          abortController.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(expire);
              void controllerEmitter(
                ['wallet', 'discardNativeEvmFeeReview'],
                [prepared.id]
              ).catch(() => undefined);
            },
            { once: true }
          );
          return;
        }
        const {
          feeDetails,
          feeSafety,
          formTx,
          isInvalidTxData,
          gasLimitError,
          recommendationOnly,
        } = await fetchGasAndDecodeFunction(
          txForEstimation,
          activeNetwork,
          approvedContext,
          smartAccountFeeOverrides
        );

        if (preparationIsCurrent()) {
          setHasGasError(gasLimitError);
          setHasTxDataError(isInvalidTxData);
          setFee(feeDetails);
          quotedApprovalDataRef.current = txForEstimation.data;
          feeQuoteKeyRef.current = smartAccountQuoteKey;
          setFeeQuoteNeedsRefresh(false);
          setFeeSafetyAdjustment(feeSafety || {});
          setAcceptedDappFeeRequest(false);
          setFeeRecommendationOnly(Boolean(recommendationOnly));
          setTx(formTx);
          setInitialReviewError(undefined);
          setInitialLoading(false);
        }
      } catch (e) {
        // Don't handle error if request was aborted
        if (e.name === 'AbortError') {
          return;
        }

        if (
          preparationIsCurrent() &&
          generation === closeGenerationRef.current &&
          (isSmartAccountApproval || genericFeeKeyRef.current === genericFeeKey)
        ) {
          if (!isSmartAccountApproval && e?.transactionNotBroadcast === true) {
            if (e.code === TRANSACTION_APPROVAL_LOADING) {
              // Start a fresh preparation. The worker independently checks
              // both document identities and the current operation again.
              if (!didRetryPreparation) {
                didRetryPreparation = true;
                setInitialLoading(true);
                preparationRetry = setTimeout(
                  () => void getGasAndFunction(),
                  250
                );
                return;
              }
              setFailedFeeView(undefined);
              setInitialReviewError('app.transactionApprovalLoading');
              setInitialLoading(false);
              return;
            }
            if (e.code === TRANSACTION_APPROVAL_EXPIRED) {
              setFailedFeeView(undefined);
              setInitialReviewError('app.approvalExpired');
              setInitialLoading(false);
              return;
            }
          }
          setFailedFeeView(undefined);
          setInitialLoading(false);
          if (nonceRefreshRequired) {
            setNonceRefreshing(false);
            alert.error(t(legacyEvmNonceErrorKey(e) || 'send.cantCompleteTxs'));
            return;
          }
          const legacyKey = legacyEvmNonceErrorKey(e);
          if (legacyKey) {
            setInitialReviewError(legacyKey);
            alert.error(t(legacyKey));
            return;
          }
          if (!isSmartAccountApproval) {
            if (e?.failedFeeRequest)
              setFailedFeeView({
                key: genericFeeKey,
                request: e.failedFeeRequest,
              });
            setInitialReviewError(
              e?.code === 'DAPP_FEE_REVERTED'
                ? 'send.feeEstimateReverted'
                : e?.code === 'DAPP_FEE_ESTIMATE_UNAVAILABLE'
                ? 'send.feeEstimateUnsupported'
                : e?.code === 'DAPP_FEE_INSUFFICIENT_FUNDS'
                ? 'send.insufficientFundsForGas'
                : 'send.unableToCalculateFees'
            );
            return;
          }
          const pendingKey = smartAccountPendingReviewKey(e);
          if (pendingKey) {
            setInitialReviewError(pendingKey);
            return;
          }
          logError('error getting fees', 'Transaction', e);
          alert.error(t('send.txWillFail'), e);
          await clearTransactionNavigationState();
          if (!isMounted) return;
          feeErrorCloseTimeout = scheduleErrorClose(3000, generation) ?? null;
        }
      }
    };

    // If the request used an ENS name that failed to resolve, skip gas estimation
    if (
      !(
        toRaw.toLowerCase().endsWith('.eth') &&
        !toAddressForProvider &&
        ensResolutionFailed
      )
    ) {
      getGasAndFunction();
    }

    return () => {
      isMounted = false;
      abortController.abort();
      if (preparationRetry !== undefined) clearTimeout(preparationRetry);
      if (
        feeErrorCloseTimeout !== null &&
        closeTimeoutRef.current === feeErrorCloseTimeout
      ) {
        clearTimeout(feeErrorCloseTimeout);
        closeTimeoutRef.current = null;
      }
    };
  }, [
    txForEstimation,
    hasInvalidCustomAllowance,
    toAddressForProvider,
    toRaw,
    activeNetwork.chainId,
    ensResolutionFailed,
    targetedErc20ContractAddress,
    isSmartAccountApproval,
    hasGenericSoftwareAdmission,
    smartAccountFeeOverrides,
    smartAccountQuoteKey,
    feeQuoteRevision,
    genericFeeKey,
  ]); // ensure we wait for resolved address

  const verifiedTransferContract = assetTransfer?.standardVerified
    ? assetTransfer.contract.toLowerCase()
    : undefined;
  // Check for contract interaction with non-contract address.
  useEffect(() => {
    const checkContract = async () => {
      // Only check once per transaction
      if (
        hasCheckedContract ||
        !toAddressForProvider ||
        !dataTx?.data ||
        isCheckingContract ||
        verifiedTransferContract === toAddressForProvider.toLowerCase()
      ) {
        return;
      }

      // Skip if no data or data is just '0x' (simple transfer)
      const hasCallData =
        dataTx.data && dataTx.data !== '0x' && dataTx.data.length > 2;
      if (!hasCallData) {
        return;
      }

      // Skip contract deployments (no 'to' address)
      if (
        !toAddressForProvider ||
        toAddressForProvider === '0x0000000000000000000000000000000000000000'
      ) {
        return;
      }

      setIsCheckingContract(true);

      try {
        // Check if address is a contract
        const isContract = await controllerEmitter(
          ['wallet', 'isContractAddress'],
          [toAddressForProvider]
        );

        // Show warning if sending call data to non-contract address
        if (!isContract) {
          setShowContractWarning(true);
        }
      } catch (error) {
        console.error('Error checking contract address:', error);
        // In case of error, don't show warning to avoid false positives
      } finally {
        setIsCheckingContract(false);
        setHasCheckedContract(true);
      }
    };

    if (
      !initialLoading &&
      (toAddressForProvider || !toRaw.toLowerCase().endsWith('.eth'))
    ) {
      checkContract();
    }
  }, [
    toAddressForProvider,
    toRaw,
    dataTx?.data,
    hasCheckedContract,
    initialLoading,
    verifiedTransferContract,
  ]);

  useEffect(() => {
    setValueAndCurrency(formattedValueAndCurrency);
  }, [formattedValueAndCurrency]);

  // Navigate when transaction is confirmed
  useEffect(() => {
    if (confirmed) {
      // Clear navigation state when actually navigating
      const cleanup = clearTransactionNavigationState().then(
        () => true,
        (error) => {
          console.error(
            '[SendTransaction] Failed to clear navigation state on success:',
            error
          );
          return false;
        }
      );

      if (isExternal) {
        // Show success toast
        alert.success(t('transactions.youCanCheckYour'));
        // Close window after showing success message
        const generation = closeGenerationRef.current;
        if (closeTimeoutRef.current !== null)
          clearTimeout(closeTimeoutRef.current);
        const timeout = setTimeout(async () => {
          if (
            !mountedRef.current ||
            generation !== closeGenerationRef.current ||
            closeTimeoutRef.current !== timeout ||
            approvalActionRef.current !== 'completed'
          )
            return;
          approvalActionRef.current = 'dismissed';
          closeTimeoutRef.current = null;
          if (!(await cleanup)) return;
          if (!mountedRef.current || generation !== closeGenerationRef.current)
            return;
          if (txResponse) {
            // Dispatch event right before closing
            dispatchBackgroundEvent(`${eventName}.${host}`, txResponse);
          }
          window.close();
        }, 2000);
        closeTimeoutRef.current = timeout;
      } else {
        // For internal navigation, navigate immediately
        // The loading spinner will disappear when component unmounts
        navigate('/home');
      }
    }
  }, [confirmed, alert, t, navigate, isExternal, txResponse, eventName, host]);

  // Fetch token info for approval transactions
  useEffect(() => {
    const scope = approvalMetadataScope;
    if (
      !scope.isApproval ||
      !scope.standardVerified ||
      !scope.contractAddress ||
      !scope.isApprovedContext
    )
      return;
    let cancelled = false;
    const canApplyMetadata = () =>
      !cancelled &&
      currentApprovalMetadataScope.current === scope &&
      getApprovalWalletContextKey(store.getState()) === scope.walletContextKey;

    const getTokenInfo = async (contractAddress: string) => {
      try {
        if (scope.approvalType === 'erc20-amount') {
          // Fetch ERC-20 token info
          const tokenInfo = (await controllerEmitter(
            ['wallet', 'getERC20TokenInfo'],
            [contractAddress, scope.accountAddress, scope.approvedContext]
          )) as {
            balance: string;
            decimals: number;
            name: string;
            symbol: string;
          };

          const safeDecimals = parseErc20Decimals(tokenInfo.decimals);
          if (!canApplyMetadata()) return;
          setApprovalMetadata({
            scope,
            tokenInfo: {
              tokenSymbol: tokenInfo.symbol,
              tokenDecimals: safeDecimals,
            },
          });
        } else if (
          scope.approvalType === 'erc721-single' ||
          scope.approvalType === 'nft-all'
        ) {
          // Fetch NFT collection info
          const tokenDetails = (await controllerEmitter(
            ['wallet', 'getTokenDetails'],
            [contractAddress, scope.accountAddress, scope.approvedContext]
          )) as any;
          if (!canApplyMetadata()) return;
          // For single NFT approvals, try to get token metadata
          const tokenId =
            scope.approvalType === 'erc721-single'
              ? formatApprovalNftTokenId(scope.decodedTx?.inputs?.[1])
              : undefined;
          setApprovalMetadata({
            scope,
            tokenInfo: tokenDetails
              ? {
                  tokenSymbol: tokenDetails.symbol || 'NFT',
                  tokenDecimals: 0, // NFTs don't have decimals
                }
              : undefined,
            nftInfo: tokenId ? { tokenId } : undefined,
          });
        }
      } catch (error) {
        console.error('Failed to get token info:', error);
      }
    };

    getTokenInfo(scope.contractAddress);

    return () => {
      cancelled = true;
    };
  }, [approvalMetadataScope]);

  // The allowance editor accepts human-readable token units and is available
  // only for plain approve calls. Increment/decrement methods keep their
  // original calldata and cannot be rewritten through this state.
  useEffect(() => {
    if (!isApproval || !canEditCurrentApproval) {
      setCustomApprovedAllowanceAmount({
        isCustom: false,
        defaultAllowanceValue: '0',
        customAllowanceValue: null,
      });
      return;
    }

    if (approvedTokenInfos?.tokenDecimals === undefined) return;

    try {
      setCustomApprovedAllowanceAmount({
        isCustom: false,
        defaultAllowanceValue: formatApprovalTokenAmount(
          decodedTxData?.inputs?.[1],
          approvedTokenInfos.tokenDecimals
        ),
        customAllowanceValue: null,
      });
    } catch {
      setCustomApprovedAllowanceAmount({
        isCustom: false,
        defaultAllowanceValue: '0',
        customAllowanceValue: null,
      });
    }
  }, [
    isApproval,
    canEditCurrentApproval,
    decodedTxData?.inputs,
    approvedTokenInfos?.tokenDecimals,
  ]);

  const failedRequest =
    initialReviewError &&
    currentApprovalWalletContextKey === approvedWalletContextKey &&
    failedFeeView?.key === genericFeeKey
      ? failedFeeView.request
      : undefined;
  const failedData = failedRequest ? txForEstimation.data : undefined;
  const failedAsset = useMemo(
    () => decodeAssetTransfer(failedData, failedRequest?.to),
    [failedData, failedRequest]
  );
  const failedApproval =
    failedData && failedRequest?.to
      ? summarizeApproval(failedData, failedRequest.to)
      : null;
  const canRetryInitialReview =
    initialReviewError !== 'app.approvalExpired' &&
    initialReviewError !== 'send.feeEstimateReverted' &&
    initialReviewError !== 'send.feeEstimateUnsupported';

  const renderFeeNoticeText = (title: string, description: string) => (
    <>
      <p className="text-warning-info text-xs font-semibold mb-1">{t(title)}</p>
      <p className="text-warning-info text-xs leading-5">{t(description)}</p>
    </>
  );

  return (
    <>
      <EditPriorityModal
        showModal={isOpen}
        setIsOpen={updateFeeEditorOpen}
        customFee={customFee}
        setCustomFee={updateCustomFee}
        setHaveError={() => {
          // No-op function since haveError is not used
        }}
        fee={fee}
        estimatedFeeFloor={fee}
        isSendLegacyTransaction={isLegacyTransaction}
        defaultGasLimit={100000} // General transactions can vary widely
      />

      {canEditCurrentApproval &&
        approvedTokenInfos?.tokenDecimals !== undefined && (
          <EditApprovedAllowanceValueModal
            showModal={openEditAllowanceModal}
            host={host}
            approvedTokenInfos={approvedTokenInfos}
            customApprovedAllowanceAmount={customApprovedAllowanceAmount}
            setCustomApprovedAllowanceAmount={setCustomApprovedAllowanceAmount}
            setOpenEditFeeModal={setOpenEditAllowanceModal}
          />
        )}

      <WarningModal
        show={showContractWarning}
        onClose={() => setShowContractWarning(false)}
        title={t('send.potentialMistake')}
        description={t('send.contractDataToNonContract')}
        warningMessage={`${t('nftDetails.network')}: ${
          activeNetwork.label || activeNetwork.url
        }\n${t('send.address')}: ${ellipsis(dataTx?.to || '', 6, 4)}`}
        buttonText={t('settings.gotIt')}
      />

      {initialLoading && !initialReviewError ? (
        <div className="flex items-center justify-center min-h-[400px]">
          <LoadingComponent />
        </div>
      ) : initialReviewError ? (
        <div className="flex w-full flex-col">
          <div
            className="overflow-y-auto px-4 py-4"
            style={{
              paddingBottom:
                'calc(var(--pali-toast-footer-clearance, 7rem) + 1rem)',
            }}
          >
            {failedRequest && (
              <>
                <h2 className="text-lg font-semibold mb-3">
                  {t('send.transactionDetails')}
                </h2>
                {(!failedData || failedData === '0x') && (
                  <div className="mb-4">
                    <p className="text-xs text-brand-graylight">
                      {t('send.requestedNativeValue')}
                    </p>
                    <p className="break-words text-2xl font-semibold">
                      {formatEther(BigNumber.from(failedRequest.value))}{' '}
                      {activeNetwork.currency?.toUpperCase()}
                    </p>
                  </div>
                )}
                {failedAsset && (
                  <AssetTransferSummary
                    transfer={createAssetTransferDisplay(failedAsset)}
                    compact
                  />
                )}
                {failedApproval && (
                  <section className="text-xs space-y-2 rounded-lg bg-bkg-2 p-3 my-3 break-words">
                    <h3 className="font-semibold">
                      {t('send.unverifiedApprovalRequest')}
                    </h3>
                    <p>
                      {t(`transactions.methodNames.${failedApproval.method}`)}
                    </p>
                    <p>
                      {t('send.approvalAuthority')} {failedApproval.authority}
                    </p>
                    {failedApproval.amountUnits !== undefined && (
                      <p>
                        {t('assetTransfer.rawUnits')}{' '}
                        {failedApproval.amountUnits}
                      </p>
                    )}
                    {failedApproval.approved !== undefined && (
                      <p>
                        {t('send.approvalRawValue')}{' '}
                        {String(failedApproval.approved)}
                      </p>
                    )}
                  </section>
                )}
                <dl className="text-xs space-y-2 rounded-lg bg-bkg-2 p-3 mb-3 break-words">
                  {host && (
                    <>
                      <dt>{t('transactions.origin')}</dt>
                      <dd>{host}</dd>
                    </>
                  )}
                  <dt>{t('nftDetails.network')}</dt>
                  <dd>{activeNetwork.label || approvedContext.chainId}</dd>
                  <dt>{t('send.from')}</dt>
                  <dd>{failedRequest.from}</dd>
                  <dt>{t('send.to')}</dt>
                  <dd>
                    {failedRequest.to === null
                      ? t('transactions.replay.creation')
                      : failedRequest.to || t('receive.addressUnavailable')}
                  </dd>
                  {failedData && failedData !== '0x' && (
                    <>
                      <dt>{t('send.requestedNativeValue')}</dt>
                      <dd>
                        {formatEther(BigNumber.from(failedRequest.value))}{' '}
                        {activeNetwork.currency?.toUpperCase()}
                      </dd>
                    </>
                  )}
                </dl>
                {failedData && failedData !== '0x' && (
                  <details className="mt-3 text-xs">
                    <summary>{t('send.data')}</summary>
                    <code>
                      {failedData.length > 10
                        ? `${failedData.slice(0, 10)}…`
                        : failedData}
                    </code>
                  </details>
                )}
              </>
            )}
          </div>
          <ToastActionFooter className="fixed bottom-0 left-0 right-0 bg-bkg-3 border-t border-brand-gray300 px-4 py-3 z-50">
            <div className="mb-3">
              {(failedRequest || initialLoading) && (
                <div
                  role={initialLoading ? 'status' : undefined}
                  className="flex justify-between gap-3 text-xs font-semibold"
                >
                  <span>{t('send.networkFee')}</span>
                  <span>
                    {t(
                      initialLoading
                        ? 'send.calculating'
                        : 'send.feeUnavailable'
                    )}
                  </span>
                </div>
              )}
              {!initialLoading && (
                <p
                  className="mt-1 text-xs leading-5 text-warning-info"
                  role="alert"
                >
                  {t(initialReviewError)}
                </p>
              )}
            </div>
            <div className="flex gap-3 justify-center">
              <Button
                variant="secondary"
                type="button"
                disabled={closing}
                onClick={handleCancel}
              >
                {t(
                  initialReviewError === 'app.approvalExpired'
                    ? 'buttons.close'
                    : 'buttons.cancel'
                )}
              </Button>
              {canRetryInitialReview && (
                <Button
                  variant="primary"
                  type="button"
                  disabled={closing || initialLoading}
                  onClick={() => {
                    if (initialLoading || closing) return;
                    setInitialLoading(true);
                    setFeeQuoteRevision((revision) => revision + 1);
                  }}
                >
                  {t('receive.retry')}
                </Button>
              )}
            </div>
          </ToastActionFooter>
        </div>
      ) : tx?.from ? (
        <div data-transaction-review className="flex flex-col w-full h-screen">
          <div
            className="flex-1 overflow-y-auto pb-20 remove-scrollbar"
            style={{
              paddingBottom:
                'max(5rem, calc(var(--pali-toast-footer-clearance, 0px) + 1rem))',
            }}
          >
            {isApproval ? (
              // Approval-specific UI
              <div className="flex flex-col items-center justify-center w-full divide-bkg-3 divide-dashed divide-y">
                <div className="pb-4 w-full">
                  <div className="flex flex-col gap-4 items-center justify-center w-full text-center text-brand-white font-poppins font-thin">
                    <div
                      className="mb-1.5 p-3 text-xs rounded-xl"
                      style={{ backgroundColor: 'rgba(22, 39, 66, 1)' }}
                    >
                      <span className="text-sm font-medium font-thin">
                        {host}
                      </span>
                    </div>

                    {!standardVerified && (
                      <span className="text-brand-white text-lg">
                        {t('send.unverifiedApprovalRequest')}
                      </span>
                    )}
                    {!standardVerified && (
                      <span className="text-brand-graylight text-sm">
                        {t('send.approvalStandardUnverified')}
                      </span>
                    )}
                    {verifiedErc20Approval && (
                      <>
                        <span className="text-brand-white text-lg">
                          {t(
                            getErc20ApprovalHeadingKey(
                              effectiveApprovalData?.decodedTx
                            )
                          )}{' '}
                          <span className="text-brand-royalbluemedium font-semibold">
                            {approvedTokenInfos?.tokenSymbol ||
                              t('send.unknownToken', {
                                address: dataTx?.to?.slice(0, 8),
                                interpolation: { escapeValue: false },
                              })}
                          </span>
                        </span>
                      </>
                    )}

                    {approvalType === 'erc721-single' && (
                      <>
                        <span className="text-brand-white text-lg">
                          {t(
                            approvalDetails.isNftRevocation
                              ? 'send.revokeNftApproval'
                              : 'send.approveNftTransfer'
                          )}
                        </span>
                        <span className="text-brand-graylight text-sm max-w-full break-words">
                          {approvalDetails.isNftRevocation ? (
                            t('send.revokeNftApprovalDescription', {
                              token:
                                approvedTokenInfos?.tokenSymbol ||
                                t('send.unknownNft', {
                                  address: dataTx?.to?.slice(0, 8),
                                  interpolation: { escapeValue: false },
                                }),
                              tokenId:
                                nftInfo?.tokenId ||
                                formatApprovalNftTokenId(
                                  decodedTxData?.inputs?.[1]
                                ) ||
                                '...',
                              interpolation: { escapeValue: false },
                            })
                          ) : (
                            <>
                              {t('send.allowTransferOf')}{' '}
                              {approvedTokenInfos?.tokenSymbol ||
                                t('send.unknownNft', {
                                  address: dataTx?.to?.slice(0, 8),
                                  interpolation: { escapeValue: false },
                                })}{' '}
                              #
                              {nftInfo?.tokenId ||
                                formatApprovalNftTokenId(
                                  decodedTxData?.inputs?.[1]
                                ) ||
                                '...'}
                            </>
                          )}
                        </span>
                      </>
                    )}

                    {standardVerified && approvalType === 'nft-all' && (
                      <>
                        <span className="text-brand-white text-lg">
                          {decodedTxData?.inputs?.[1]
                            ? t('send.grantCollectionAccess')
                            : t('send.revokeCollectionAccess')}
                        </span>
                        <span className="text-brand-graylight text-sm">
                          {decodedTxData?.inputs?.[1]
                            ? t('send.grantCollectionControl', {
                                token:
                                  approvedTokenInfos?.tokenSymbol ||
                                  tokenStandard,
                                interpolation: { escapeValue: false },
                              })
                            : t('send.revokeCollectionAccessDescription', {
                                token:
                                  approvedTokenInfos?.tokenSymbol ||
                                  tokenStandard,
                                interpolation: { escapeValue: false },
                              })}
                        </span>
                        {decodedTxData?.inputs?.[1] && (
                          <div className="mt-2 p-3 bg-red-900/20 border border-red-500 rounded-lg">
                            <span className="text-red-400 text-xs">
                              ⚠️ {t('send.warningCollectionControl')}
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 items-center justify-center mt-4 w-full">
                    <ApprovalDetails
                      {...approvalDetails}
                      context={approvedContext}
                      approved={
                        typeof decodedTxData?.inputs?.[1] === 'boolean'
                          ? decodedTxData.inputs[1]
                          : undefined
                      }
                      formattedAmount={displayedApprovalAmount}
                      standardVerified={standardVerified}
                      isUnlimited={isUnlimitedApproval}
                      tokenSymbol={approvedTokenInfos?.tokenSymbol}
                      tokenDecimals={approvedTokenInfos?.tokenDecimals}
                    />

                    {canEditCurrentApproval &&
                      approvedTokenInfos?.tokenDecimals !== undefined && (
                        <div>
                          <button
                            type="button"
                            className="text-blue-300 text-sm"
                            disabled={loading || closing || confirmed}
                            onClick={() => {
                              if (
                                loading ||
                                closing ||
                                confirmed ||
                                approvalActionRef.current !== 'ready'
                              )
                                return;
                              setOpenEditAllowanceModal(true);
                            }}
                          >
                            {t('send.editPermission')}
                          </button>
                        </div>
                      )}

                    {approvalType === 'erc721-single' && (
                      <div className="mt-2 text-center">
                        <p className="text-brand-white text-sm">
                          {t('send.tokenId')}:{' '}
                          {nftInfo?.tokenId ||
                            formatApprovalNftTokenId(
                              decodedTxData?.inputs?.[1]
                            )}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              // Regular transaction UI
              <div className="flex flex-col items-center justify-center w-full text-center text-brand-white font-poppins ">
                <div className="flex flex-col items-center mb-6 text-center">
                  <div className="relative w-[50px] h-[50px] bg-brand-pink200 rounded-[100px] flex items-center justify-center mb-2">
                    <img
                      className="relative w-[30px] h-[30px]"
                      src={'/assets/all_assets/ArrowUp.svg'}
                      alt=""
                    />
                  </div>
                  {assetTransfer ? (
                    <AssetTransferSummary
                      transfer={assetTransfer}
                      context={approvedContext}
                    />
                  ) : (
                    <>
                      <p className="text-brand-gray200 text-xs font-light">
                        {t('buttons.send')}
                      </p>
                      <p className="text-white text-base">{valueAndCurrency}</p>
                    </>
                  )}
                  {assetTransfer && (
                    <p className="text-brand-gray200 text-xs mt-3">
                      {t('assetTransfer.nativeValue')}:{' '}
                      <span className="text-brand-white">
                        {valueAndCurrency}
                      </span>
                    </p>
                  )}
                </div>

                <div className="py-2 text-white text-xs flex w-full justify-between border-b border-dashed border-alpha-whiteAlpha300">
                  <p>{t('components.local')}</p>
                  <p>{host}</p>
                </div>
                <div className="py-2 text-white text-xs flex w-full justify-between">
                  <p>{t('send.method')}</p>
                  <p>
                    {formatMethodName(
                      decodedTxData?.method || 'Contract Interaction',
                      activeNetwork.currency,
                      t
                    )}
                  </p>
                </div>

                {hasTxDataError && (
                  <span className="text-red-600 text-sm my-4">
                    {t('send.contractEstimateError')}
                  </span>
                )}

                {hasGasError && (
                  <span className="disabled text-xs my-4 text-center">
                    {t('send.rpcEstimateError')}
                  </span>
                )}
              </div>
            )}

            {(hasDappFeeSafetyAdjustment && !acceptedDappFeeRequest) ||
            isCurrentFeeBelowEstimate ? (
              <div className="w-full mt-4">
                {hasDappFeeSafetyAdjustment && !acceptedDappFeeRequest && (
                  <div className="rounded-xl border border-warning-info bg-warning-info bg-opacity-10 p-3 text-left">
                    {renderFeeNoticeText(
                      feeRecommendationOnly
                        ? 'send.feeBelowEstimateTitle'
                        : 'send.dappFeeRaisedTitle',
                      feeRecommendationOnly
                        ? 'send.customFeeBelowEstimateWarning'
                        : 'send.dappFeeRaisedDescription'
                    )}
                    <button
                      type="button"
                      className="mt-2 text-xs text-brand-white underline"
                      disabled={editingDisabled}
                      onClick={handleUseDappFeeRequest}
                    >
                      {t('send.useDappFeeRequest')}
                    </button>
                    {feeRecommendationOnly && (
                      <button
                        type="button"
                        className="mt-2 ml-3 text-xs text-brand-white underline"
                        disabled={editingDisabled}
                        onClick={handleUseNetworkFeeSuggestion}
                      >
                        {t('send.useNetworkFeeSuggestion')}
                      </button>
                    )}
                  </div>
                )}

                {isCurrentFeeBelowEstimate && (
                  <div className="mt-2 rounded-xl border border-warning-info bg-warning-info bg-opacity-10 p-3 text-left">
                    {renderFeeNoticeText(
                      'send.feeBelowEstimateTitle',
                      'send.customFeeBelowEstimateWarning'
                    )}
                  </div>
                )}
              </div>
            ) : null}

            <div className="w-full mt-6">
              <div
                className="flex gap-2 flex-wrap text-center text-brand-white font-normal"
                id="tabExample"
                role="tablist"
              >
                {tabElements.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`${tab.id}-tab`}
                    aria-controls={tab.id}
                    aria-selected={tab.id === tabSelected}
                    tabIndex={tab.id === tabSelected ? 0 : -1}
                    className={`h-[40px] w-[92px] text-base font-normal cursor-pointer hover:opacity-60 rounded-t-[20px] py-[8px] px-[16px] ${
                      tab.id === tabSelected
                        ? 'bg-brand-blue600'
                        : 'bg-alpha-whiteAlpha200'
                    }`}
                    onClick={() => setTabSelected(tab.id)}
                    onKeyDown={handleTabKeyDown}
                  >
                    {t(`send.${tab.tabName.toLowerCase()}`)}
                  </button>
                ))}
              </div>
            </div>

            <div id="tabContentExample" className="flex flex-col w-full">
              {tabComponents.map((component) => (
                <div
                  key={component.id}
                  className={`${
                    component.id !== tabSelected
                      ? 'hidden'
                      : 'flex flex-col w-full justify-center items-center'
                  }`}
                  id={component.id}
                  role="tabpanel"
                  aria-labelledby={`${component.id}-tab`}
                >
                  {component.component === 'details' ? (
                    <TransactionDetailsComponent
                      tx={tx}
                      decodedTx={decodedTxData}
                      customNonce={customNonce}
                      editingDisabled={editingDisabled}
                      setCustomNonce={updateCustomNonce}
                      setCustomFee={updateCustomFee}
                      setHaveError={() => {
                        // No-op function since haveError is not used
                      }}
                      setFee={setFee}
                      fee={fee}
                      setIsOpen={updateFeeEditorOpen}
                      customFee={customFee}
                    />
                  ) : component.component === 'data' &&
                    effectiveApprovalData ? (
                    <TransactionDataComponent
                      decodedTx={effectiveApprovalData?.decodedTx}
                    />
                  ) : component.component === 'hex' && effectiveApprovalData ? (
                    <TransactionHexComponent
                      dataHex={effectiveApprovalData?.data}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          </div>

          {/* Fixed button container at bottom */}
          <ToastActionFooter className="fixed bottom-0 left-0 right-0 bg-bkg-3 border-t border-brand-gray300 px-4 py-3 shadow-lg z-50">
            <DeviceWaitingBanner
              account={activeAccount}
              show={loading}
              waitingForPasskey={signingAuthenticator === 'p256-webauthn'}
            />
            <PqSigningOverlay
              expectedSeconds={90}
              show={signingAuthenticator === 'slh-dsa'}
              subtitle={t('settings.slhDsaSigningOverlayDescription')}
              title={t('settings.slhDsaSigningInProgress')}
              warningSeconds={180}
            />
            {submissionUnknown && (
              <p
                role="status"
                className="mb-3 rounded-lg border border-brand-yellowInfo p-3 text-center text-sm text-white"
              >
                {t('transactions.replay.unknown')}
              </p>
            )}
            {hasTxDataError && (
              <p className="text-center text-warning-error text-xs mb-2">
                {t('send.contractEstimateError')}
              </p>
            )}
            {(hasInvalidApprovalDetails || hasInvalidCustomAllowance) && (
              <p className="text-center text-warning-error text-xs mb-2">
                {t('send.invalidApprovalDetails')}
              </p>
            )}
            {!hasInvalidCustomAllowance && !hasCurrentApprovalDataQuote && (
              <p className="text-center text-xs mb-2">
                {t('send.calculating')}
              </p>
            )}
            {!isSmartAccountApproval &&
              hasCurrentGenericFee &&
              genericFeeView && (
                <div className="mb-3 text-center">
                  <p className="text-xs text-brand-gray200">
                    {t('transactions.replay.maximumFee')}
                  </p>
                  <p className="break-all text-sm">
                    {formatEther(genericFeeView.quote.maximumFeeUnits)}{' '}
                    {activeNetwork.currency}
                  </p>
                </div>
              )}
            {feeQuoteNeedsRefresh && (
              <div className="text-center text-warning-info text-xs mb-2">
                <p>
                  {t(
                    isSmartAccountApproval
                      ? 'send.smartAccountFeeQuoteChanged'
                      : 'send.feeReviewExpired'
                  )}
                </p>
                <Button
                  type="button"
                  onClick={() =>
                    setFeeQuoteRevision((revision) => revision + 1)
                  }
                >
                  {t('send.refreshFeeQuote')}
                </Button>
              </div>
            )}
            {nonceRefreshRequired && !nonceRefreshing && (
              <div className="mb-3 flex justify-center">
                <Button
                  variant="secondary"
                  type="button"
                  onClick={() =>
                    void refreshAutomaticNonce(closeGenerationRef.current)
                  }
                >
                  {t('receive.retry')}
                </Button>
              </div>
            )}
            <div className="flex gap-3 justify-center">
              <Button
                variant="secondary"
                type="button"
                disabled={
                  closing || confirmed || (loading && !submissionUnknown)
                }
                onClick={handleCancel}
              >
                {t(submissionUnknown ? 'buttons.close' : 'buttons.cancel')}
              </Button>

              <Button
                variant="primary"
                type="button"
                loading={loading}
                disabled={
                  closing ||
                  confirmed ||
                  submissionUnknown ||
                  nonceRefreshRequired ||
                  !hasCurrentSmartAccountFeeQuote ||
                  !hasCurrentGenericFee ||
                  !hasCurrentApprovalDataQuote ||
                  hasTxDataError ||
                  hasInvalidApprovalDetails ||
                  hasInvalidCustomAllowance
                }
                onClick={handleConfirm}
              >
                {t('buttons.confirm')}
              </Button>
            </div>
          </ToastActionFooter>
        </div>
      ) : // Render a clear error state when ENS couldn't be resolved
      ensResolutionFailed ? (
        <div className="flex w-full flex-col pb-24">
          <div className="flex flex-1 items-center justify-center px-6 py-6 text-center">
            <div className="bg-bkg-2 border border-bkg-4 rounded-2xl p-4 max-w-md w-full">
              <p className="text-white text-sm mb-2">
                {t('send.unableToResolveEns')}
              </p>
              <p className="text-brand-gray200 text-xs">
                {t('send.verifyEnsOrUseAddress')}
              </p>
            </div>
          </div>
          <ToastActionFooter className="fixed bottom-0 left-0 right-0 bg-bkg-3 border-t border-brand-gray300 px-4 py-3 z-50">
            <Button
              variant="secondary"
              type="button"
              disabled={closing}
              onClick={handleCancel}
            >
              {t('buttons.cancel')}
            </Button>
          </ToastActionFooter>
        </div>
      ) : null}
    </>
  );
};
