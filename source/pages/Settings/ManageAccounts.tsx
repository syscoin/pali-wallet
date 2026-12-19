import React, {
  useCallback,
  useMemo,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';

import ledgerLogo from 'assets/all_assets/ledgerLogo.png';
import trezorLogo from 'assets/all_assets/trezorLogo.png';
import { RiUserReceivedLine } from 'components/Icon/Icon';
import { LockIconSvg, PaliWhiteSmallIconSvg } from 'components/Icon/Icon';
import {
  Button,
  ConfirmationModal,
  Icon,
  IconButton,
  PageActionFooter,
} from 'components/index';
import { getControllerStatus } from 'hooks/controllerStatus';
import { useUtils } from 'hooks/index';
import { useController } from 'hooks/useController';
import { usePageLoadingState } from 'hooks/usePageLoadingState';
import { useRequestScope } from 'hooks/useRequestScope';
import type { AccountRemovalContext } from 'scripts/Background/controllers/MainController';
import store, { RootState } from 'state/store';
import { IKeyringAccountState, KeyringAccountType } from 'types/network';
import { isAccountCompatibleWithNetwork } from 'utils/accountCompatibility';
import { ellipsis } from 'utils/index';
import {
  createBrowsingNavigationContext,
  getWalletNavigationScope,
  navigateBack,
  navigateWithContext,
} from 'utils/navigationState';
import { canPublishAccountAddress } from 'utils/smartAccount/addressIdentity';

// Static account type configuration to prevent recreation
const ACCOUNT_TYPE_CONFIG = {
  [KeyringAccountType.HDAccount]: {
    label: 'Pali',
    bgColor: 'bg-brand-royalblue',
    icon: (props: any) => (
      <PaliWhiteSmallIconSvg
        className="mr-1 w-7 text-brand-gray300 opacity-80 group-hover:opacity-100 group-hover:text-brand-white transition-all duration-300"
        {...props}
      />
    ),
  },
  [KeyringAccountType.Imported]: {
    label: 'Imported',
    bgColor: 'bg-orange-500',
    icon: (props: any) => (
      <RiUserReceivedLine
        size={24}
        className="mr-1 text-white opacity-90 group-hover:opacity-100 group-hover:text-brand-white transition-all duration-300"
        {...props}
      />
    ),
  },
  [KeyringAccountType.Trezor]: {
    label: 'Trezor',
    bgColor: 'bg-green-500',
    icon: (props: any) => (
      <img
        src={trezorLogo}
        alt=""
        className="mr-1 w-5 h-5 group-hover:brightness-110 transition-all duration-300"
        style={{
          filter:
            'invert(100%) sepia(0%) saturate(0%) hue-rotate(44deg) brightness(108%) contrast(102%)',
        }}
        {...props}
      />
    ),
  },
  [KeyringAccountType.Ledger]: {
    label: 'Ledger',
    bgColor: 'bg-blue-500',
    icon: (props: any) => (
      <img
        src={ledgerLogo}
        alt=""
        className="mr-1 w-5 h-5 group-hover:brightness-110 transition-all duration-300"
        style={{
          filter:
            'invert(100%) sepia(0%) saturate(0%) hue-rotate(44deg) brightness(108%) contrast(102%)',
        }}
        {...props}
      />
    ),
  },
  [KeyringAccountType.SmartAccount]: {
    label: 'Smart Account',
    bgColor: 'bg-purple-500',
    icon: (props: any) => (
      <LockIconSvg
        className="mr-1 w-6 h-6 text-white opacity-90 group-hover:opacity-100 group-hover:text-brand-white transition-all duration-300"
        {...props}
      />
    ),
  },
} as const;

const ManageAccountsView = React.memo(() => {
  const accounts = useSelector((state: RootState) => state.vault.accounts);
  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork
  );
  const activeAccountRef = useSelector(
    (state: RootState) => state.vault.activeAccount
  );
  const activeSlip44 = useSelector(
    (state: RootState) => state.vaultGlobal.activeSlip44
  );
  const { navigate, alert } = useUtils();
  const { controllerEmitter, connectionUnavailable } = useController();
  const { isContextChanging } = usePageLoadingState();
  const { t } = useTranslation();
  const accountTypeLabel = useCallback(
    (accountType: KeyringAccountType) =>
      accountType === KeyringAccountType.Imported
        ? t('components.imported')
        : accountType === KeyringAccountType.SmartAccount
        ? t('receive.smartAccount')
        : ACCOUNT_TYPE_CONFIG[accountType].label,
    [t]
  );
  const location = useLocation();

  // Ref for the scrollable ul element
  const scrollContainerRef = useRef<HTMLUListElement>(null);

  // Track if we've already restored scroll position to prevent duplicate restoration
  const hasRestoredScrollRef = useRef(false);

  // Custom scroll restoration for the ul element
  useEffect(() => {
    if (
      location.state?.manageAccountsScrollTop !== undefined &&
      !hasRestoredScrollRef.current
    ) {
      // Small delay to ensure the component has rendered before scrolling
      if (scrollContainerRef.current) {
        hasRestoredScrollRef.current = true;
        scrollContainerRef.current.scrollTop =
          location.state.manageAccountsScrollTop;
      }
    }
  }, [location.state]);

  // State for confirmation dialog
  const [accountToRemove, setAccountToRemove] = useState<{
    account: IKeyringAccountState;
    accountType: KeyringAccountType;
    context: string;
    expectedContext: AccountRemovalContext;
  } | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const removalPanelAnchorRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (
      isRemoving &&
      document.hasFocus() &&
      document.activeElement === document.body
    )
      removalPanelAnchorRef.current
        ?.closest<HTMLElement>('[tabindex="-1"]')
        ?.focus({ preventScroll: true });
  }, [isRemoving]);
  const [removalError, setRemovalError] = useState('');
  const removalErrorRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const error = removalErrorRef.current;
    if (!removalError || !error) return;
    error.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const dialog = error.closest('[role="dialog"]');
    if (
      document.hasFocus() &&
      dialog &&
      !dialog.contains(document.activeElement)
    )
      error.focus({ preventScroll: true });
  }, [removalError]);
  const removalContext = useMemo(
    () => ({
      activeAccount: {
        ...activeAccountRef,
        address:
          accounts[activeAccountRef.type]?.[activeAccountRef.id]?.address,
      },
      network: {
        kind: activeNetwork.kind,
        chainId: activeNetwork.chainId,
        url: activeNetwork.url,
      },
      slip44: activeSlip44,
    }),
    [activeAccountRef, accounts, activeNetwork, activeSlip44]
  );
  const context = JSON.stringify(removalContext);
  const completionContext = JSON.stringify([
    getWalletNavigationScope(),
    accounts.HDAccount?.[0]?.xpub,
    location.key,
    location.pathname,
    location.search,
    location.hash,
  ]);
  const beginRemoval = useRequestScope(completionContext);
  useEffect(() => {
    setAccountToRemove(null);
    setIsRemoving(false);
    setRemovalError('');
  }, [completionContext]);
  const canConfirmRemoval =
    !isContextChanging &&
    !connectionUnavailable &&
    accountToRemove?.context === context &&
    accountToRemove.expectedContext.address ===
      accounts[accountToRemove.accountType]?.[accountToRemove.account.id]
        ?.address;
  const confirmationRef = useRef({
    account: accountToRemove,
    canConfirmRemoval,
  });
  confirmationRef.current = { account: accountToRemove, canConfirmRemoval };

  useEffect(() => {
    if (accountToRemove && !canConfirmRemoval) {
      setAccountToRemove(null);
      setRemovalError('');
    }
  }, [accountToRemove, canConfirmRemoval]);

  const editAccount = useCallback(
    (account: IKeyringAccountState, accountType: KeyringAccountType) => {
      // Create navigation context with scroll position from the ul element
      const scrollPosition = scrollContainerRef.current?.scrollTop || 0;

      const returnContext = createBrowsingNavigationContext(location, {
        manageAccountsScrollTop: scrollPosition,
      });

      navigateWithContext(
        navigate,
        '/settings/edit-account',
        { id: account.id, accountType },
        returnContext
      );
    },
    [navigate, location]
  );

  const handleClose = useCallback(() => {
    navigateBack(navigate, location);
  }, [navigate, location]);

  const isActiveAccount = useCallback(
    (account: IKeyringAccountState, type: KeyringAccountType) =>
      activeAccountRef?.id === account.id && activeAccountRef?.type === type,
    [activeAccountRef?.id, activeAccountRef?.type]
  );

  // Memoize total accounts calculation
  const totalAccounts = useMemo(
    () =>
      Object.values(accounts).reduce(
        (total, typeAccounts) => total + Object.keys(typeAccounts).length,
        0
      ),
    [accounts]
  );
  const hdAccountsCount = useMemo(
    () => Object.keys(accounts.HDAccount).length,
    [accounts.HDAccount]
  );
  // Check if account can be removed
  const canRemoveAccount = useCallback(
    (account: IKeyringAccountState, accountType: KeyringAccountType) => {
      // Don't allow removing active account
      if (isActiveAccount(account, accountType)) return false;

      // Check if this is the last account overall
      if (totalAccounts <= 1) return false;

      // HD index 0 is the default anchor used by account repair/display paths.
      if (accountType === KeyringAccountType.HDAccount) {
        if (account.id === 0) return false;

        if (hdAccountsCount <= 1) return false;
      }

      return true;
    },
    [hdAccountsCount, isActiveAccount, totalAccounts]
  );

  const handleRemoveClick = useCallback(
    (account: IKeyringAccountState, accountType: KeyringAccountType) => {
      if (isContextChanging || connectionUnavailable) return;
      setRemovalError('');
      setAccountToRemove({
        account,
        accountType,
        context,
        expectedContext: { ...removalContext, address: account.address },
      });
    },
    [isContextChanging, connectionUnavailable, context, removalContext]
  );

  const handleConfirmRemove = async () => {
    if (!accountToRemove) return;

    const state = store.getState();
    const {
      activeNetwork: network,
      activeAccount,
      accounts: currentAccounts,
    } = state.vault;
    const expected = accountToRemove.expectedContext;
    if (
      !canConfirmRemoval ||
      getControllerStatus().connectionUnavailable ||
      state.vaultGlobal.isSwitchingAccount ||
      state.vaultGlobal.networkStatus === 'switching' ||
      state.vaultGlobal.networkStatus === 'connecting' ||
      state.vaultGlobal.activeSlip44 !== expected.slip44 ||
      network.kind !== expected.network.kind ||
      network.chainId !== expected.network.chainId ||
      network.url !== expected.network.url ||
      activeAccount.id !== expected.activeAccount.id ||
      activeAccount.type !== expected.activeAccount.type ||
      currentAccounts[activeAccount.type]?.[activeAccount.id]?.address !==
        expected.activeAccount.address ||
      currentAccounts[accountToRemove.accountType]?.[accountToRemove.account.id]
        ?.address !== expected.address
    ) {
      setAccountToRemove(null);
      alert.error(t('settings.accountRemovalContextChanged'));
      return;
    }

    const isCurrent = beginRemoval();
    setRemovalError('');
    setIsRemoving(true);
    try {
      await controllerEmitter(
        ['wallet', 'removeAccount'],
        [
          accountToRemove.account.id,
          accountToRemove.accountType,
          accountToRemove.expectedContext,
        ]
      );

      if (isCurrent()) {
        alert.success(t('settings.accountRemovedSuccessfully'));
        setAccountToRemove(null);
      }
    } catch (error: any) {
      if (isCurrent()) {
        const message = error.message || t('settings.failedToRemoveAccount');
        if (
          confirmationRef.current.account === accountToRemove &&
          confirmationRef.current.canConfirmRemoval
        )
          setRemovalError(message);
        else alert.error(message);
      }
    } finally {
      if (isCurrent()) setIsRemoving(false);
    }
  };

  const handleCancelRemove = () => {
    setRemovalError('');
    setAccountToRemove(null);
  };

  const removeAccountDescription = useMemo(() => {
    if (!accountToRemove) return '';

    const { account, accountType } = accountToRemove;
    const canPublishAddress =
      Boolean(account.address) &&
      canPublishAccountAddress(account, accountType, activeNetwork.chainId);
    const confirmation = t('settings.removeAccountConfirmation', {
      accountName: canPublishAddress
        ? `${account.label} (${account.address})`
        : account.label,
      accountType: accountTypeLabel(accountType),
    });
    const hasImportedPrivateKey =
      accountToRemove.accountType === KeyringAccountType.Imported &&
      Boolean(accountToRemove.account.xprv);
    return hasImportedPrivateKey
      ? `${confirmation} ${t('settings.importedAccountRemovalWarning')}`
      : confirmation;
  }, [accountToRemove, accountTypeLabel, activeNetwork.chainId, t]);

  // Memoized unified account rendering
  const renderAccount = useCallback(
    (account: IKeyringAccountState, accountType: KeyringAccountType) => {
      const config = ACCOUNT_TYPE_CONFIG[accountType];
      const IconComponent = config.icon;
      const isSmartAccount = accountType === KeyringAccountType.SmartAccount;
      const canPublishAddress =
        Boolean(account.address) &&
        canPublishAccountAddress(account, accountType, activeNetwork.chainId);
      const accountName = canPublishAddress
        ? `${account.label} (${account.address})`
        : account.label;

      return (
        <li
          key={`${accountType}-${account.id}`}
          className="group my-0.5 py-0.5 w-full flex justify-between items-center gap-2 transition-all duration-300 border-b border-dashed border-dashed-light cursor-default"
        >
          <div
            className={
              isSmartAccount
                ? 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 min-w-0 flex-1 [@media(min-width:400px)]:flex [@media(min-width:400px)]:gap-y-2'
                : 'flex items-center gap-2 min-w-0 flex-1'
            }
          >
            <div
              className={
                isSmartAccount
                  ? 'col-span-2 flex items-center gap-1 min-w-0 flex-1'
                  : 'flex items-center gap-1 min-w-0 flex-1'
              }
            >
              <div className="transform group-hover:scale-110 transition-transform duration-300 ease-out flex-shrink-0">
                <IconComponent />
              </div>
              <span className="truncate" title={accountName}>
                {account.label} (
                {canPublishAddress
                  ? ellipsis(account.address, 4, 4)
                  : t('receive.addressUnavailable')}
                )
              </span>
            </div>
            <span
              className={`text-xs px-2 py-0.5 ${
                accountType === KeyringAccountType.Imported || isSmartAccount
                  ? 'text-black'
                  : 'text-white'
              } ${config.bgColor} rounded-full flex-shrink-0${
                isSmartAccount
                  ? ' col-start-1 row-start-2 justify-self-start'
                  : ''
              }`}
            >
              {accountTypeLabel(accountType)}
            </span>
            {isActiveAccount(account, accountType) && (
              <Icon
                name="greenCheck"
                isSvg
                className="w-4 flex-shrink-0"
                wrapperClassname={
                  isSmartAccount
                    ? 'col-start-2 row-start-2 justify-self-end'
                    : undefined
                }
              />
            )}
          </div>

          <div className="flex gap-x-2 items-center flex-shrink-0">
            <IconButton
              aria-label={`${t('buttons.edit')}: ${accountName}`}
              className="flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royalblue"
              disabled={!account.address}
              onClick={() => editAccount(account, accountType)}
              type="primary"
              shape="circle"
            >
              <Icon
                name="edit"
                size={20}
                className="hover:text-brand-royalblue text-xl"
              />
            </IconButton>

            {canRemoveAccount(account, accountType) && (
              <IconButton
                aria-label={`${t('buttons.remove')}: ${accountName}`}
                onClick={() => handleRemoveClick(account, accountType)}
                type="primary"
                shape="circle"
                className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-red-500 hover:bg-opacity-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royalblue"
              >
                <Icon
                  name="delete"
                  size={20}
                  className="hover:text-red-500 text-xl"
                />
              </IconButton>
            )}
          </div>
        </li>
      );
    },
    [
      activeNetwork.chainId,
      editAccount,
      isActiveAccount,
      canRemoveAccount,
      handleRemoveClick,
      accountTypeLabel,
      t,
    ]
  );

  // Memoize the account list computation
  const accountsList = useMemo(
    () =>
      Object.entries(accounts).flatMap(([accountType, accountsOfType]) =>
        Object.values(accountsOfType || {})
          .filter((account) =>
            isAccountCompatibleWithNetwork(account, accountType, activeNetwork)
          )
          .map((account) => ({
            account: account as IKeyringAccountState,
            accountType: accountType as KeyringAccountType,
          }))
      ),
    [accounts, activeNetwork]
  );

  return (
    <>
      <ul
        data-navigation-scroll="settings-manage-accounts"
        ref={scrollContainerRef}
        className="remove-scrollbar mb-4 w-full h-80 max-h-[calc(100dvh-16rem)] text-sm overflow-auto md:h-96"
      >
        {accountsList.map(({ account, accountType }) =>
          renderAccount(account, accountType)
        )}
      </ul>
      <PageActionFooter>
        <Button
          variant="neutral"
          className="text-sm text-brand-royalblue"
          type="button"
          fullWidth
          onClick={handleClose}
        >
          {t('buttons.close')}
        </Button>
      </PageActionFooter>

      {/* Confirmation Modal */}
      {accountToRemove && canConfirmRemoval && (
        <ConfirmationModal
          show={true}
          onClose={handleCancelRemove}
          onClick={handleConfirmRemove}
          title={t('settings.removeAccount')}
          description={removeAccountDescription}
          buttonText={t('buttons.remove')}
          isButtonLoading={isRemoving}
          actionsInBody={
            accountToRemove.accountType === KeyringAccountType.Imported &&
            Boolean(accountToRemove.account.xprv)
          }
        >
          <span ref={removalPanelAnchorRef} hidden />
          {removalError && (
            <p
              ref={removalErrorRef}
              role="alert"
              tabIndex={-1}
              className="mt-2 text-warning-error [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royalblue"
            >
              {removalError}
            </p>
          )}
        </ConfirmationModal>
      )}
    </>
  );
});

ManageAccountsView.displayName = 'ManageAccountsView';

export default ManageAccountsView;
