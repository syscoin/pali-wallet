import { QRCodeSVG } from 'qrcode.react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { findRegisteredEvmNetwork } from '../../shared/evmNetworks';
import { p2mrAddressChain } from '../../shared/p2mrPublication';
import { Button } from 'components/index';
import { useUtils } from 'hooks/index';
import { useP2MRPublication } from 'hooks/useP2MRPublication';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';
import { RootState } from 'state/store';
import { INetworkType, KeyringAccountType } from 'types/network';
import { getWalletNavigationScope } from 'utils/navigationState';
import { canPublishAccountAddress } from 'utils/smartAccount/addressIdentity';
import { isValidEthereumAddress, isValidSYSAddress } from 'utils/validations';

const ADDRESS_WAIT_TIMEOUT_MS = 8000;

export const Receive = () => {
  const { useCopyClipboard, alert, navigate } = useUtils();
  const { t } = useTranslation();
  const [timedOutScope, setTimedOutScope] = useState<string>();
  const [validationAttempt, setValidationAttempt] = useState(0);
  const validationRevision = useRef(0);
  const timeoutAttempt = useRef(0);
  const [validatedAddress, setValidatedAddress] = useState<{
    address: string;
    scope: string;
    valid: boolean;
  }>();

  const { accounts, activeAccount: activeAccountMeta } = useSelector(
    (state: RootState) => state.vault
  );
  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork
  );
  const networkCatalog = useSelector(
    (state: RootState) => state.vaultGlobal.networks[activeNetwork.kind]
  );
  const activeAccount = accounts[activeAccountMeta.type][activeAccountMeta.id];
  const walletScope = useSelector(() =>
    JSON.stringify(getWalletNavigationScope())
  );
  const hdScope =
    activeAccount?.paymentProfile === 'p2mr-hd-v1'
      ? JSON.stringify([
          activeAccountMeta.type,
          activeAccountMeta.id,
          activeAccount.xpub,
          activeNetwork.chainId,
          activeNetwork.url,
        ])
      : undefined;
  const [issued, setIssued] = useState<{ address: string; scope: string }>();
  useEffect(() => {
    if (!hdScope) return;
    let current = true;
    void controllerEmitter(['wallet', 'account', 'sys', 'setAddress'])
      .then((value) => {
        if (current && typeof value === 'string')
          setIssued({ scope: hdScope, address: value });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [hdScope, validationAttempt]);
  const address = hdScope
    ? issued?.scope === hdScope
      ? issued.address
      : ''
    : typeof activeAccount?.address === 'string'
    ? activeAccount.address
    : '';
  const isEthereum = activeNetwork.kind === INetworkType.Ethereum;
  const showBaseFunding =
    isEthereum &&
    activeAccountMeta.type === KeyringAccountType.HDAccount &&
    activeNetwork.default === true &&
    activeNetwork.currency === 'eth' &&
    findRegisteredEvmNetwork({
      id: 'base',
      chainId: String(activeNetwork.chainId),
      rpcUrl: activeNetwork.url,
    })?.id === 'base';
  const canRetryValidation =
    activeNetwork.kind === INetworkType.Syscoin && Boolean(address || hdScope);
  const isAddressReady = isEthereum
    ? Boolean(address)
    : validatedAddress?.address === address &&
      validatedAddress?.scope === walletScope;
  const publication = useP2MRPublication(
    address,
    walletScope,
    activeNetwork.chainId
  );
  const canReceive = isEthereum
    ? isValidEthereumAddress(address) &&
      canPublishAccountAddress(
        activeAccount,
        activeAccountMeta.type,
        activeNetwork.chainId
      )
    : isAddressReady && validatedAddress?.valid && publication.active;
  const [isCopied, copyText, isCurrentCopy] = useCopyClipboard(
    1000,
    walletScope
  );

  const showChainNumber = useMemo(
    () =>
      Object.values(networkCatalog).some(
        (network) =>
          network.label === activeNetwork.label &&
          network.chainId !== activeNetwork.chainId
      ),
    [networkCatalog, activeNetwork.label, activeNetwork.chainId]
  );

  const accountTypeLabel = useMemo(() => {
    switch (activeAccountMeta.type) {
      case KeyringAccountType.Trezor:
        return 'Trezor';
      case KeyringAccountType.Ledger:
        return 'Ledger';
      case KeyringAccountType.SmartAccount:
        return t('receive.smartAccount');
      case KeyringAccountType.Imported:
        return t('components.imported');
      default:
        return t('receive.hdAccount');
    }
  }, [activeAccountMeta.type, t]);

  useEffect(() => {
    if (!isCopied) return;

    alert.success(t('home.addressCopied'), undefined, isCurrentCopy);
  }, [isCopied, isCurrentCopy, alert, t]);

  useEffect(() => {
    let current = true;
    const revision = ++validationRevision.current;
    setValidatedAddress(undefined);
    if (!address || isEthereum) return;
    const complete = (valid: boolean) => {
      if (current && revision === validationRevision.current)
        setValidatedAddress({ address, scope: walletScope, valid });
    };
    if (activeNetwork.kind === INetworkType.Syscoin)
      void isValidSYSAddress(address, activeNetwork.chainId).then(complete);
    else complete(false);
    return () => {
      current = false;
      validationRevision.current += 1;
    };
  }, [
    address,
    walletScope,
    activeNetwork.kind,
    activeNetwork.chainId,
    isEthereum,
    validationAttempt,
  ]);

  // Neither missing addresses nor unfinished validation may spin forever.
  useEffect(() => {
    setTimedOutScope(undefined);
    if (isAddressReady) return;
    const attempt = validationAttempt;
    const timer = setTimeout(() => {
      if (timeoutAttempt.current === attempt) setTimedOutScope(walletScope);
    }, ADDRESS_WAIT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [isAddressReady, walletScope, validationAttempt]);

  const retryValidation = () => {
    // Retire a timed-out response before React runs effect cleanup.
    if (!publication.active) void publication.check();
    validationRevision.current += 1;
    timeoutAttempt.current += 1;
    setValidatedAddress(undefined);
    setTimedOutScope(undefined);
    setValidationAttempt(timeoutAttempt.current);
  };

  return (
    <>
      {canReceive ? (
        <div className="flex flex-col items-center justify-center w-full pb-4">
          {/* Network + account-type context so users verify they're on the
              right chain before sharing the address */}
          <div className="flex max-w-full items-center gap-2 mb-4 px-3 py-1 rounded-full bg-alpha-whiteAlpha100 border border-alpha-whiteAlpha300">
            <span className="min-w-0 break-words text-xs text-white font-medium">
              {showChainNumber ? (
                <>
                  <span className="block">{activeNetwork.label}</span>
                  <span className="block text-xs font-normal text-brand-gray200">
                    {t('settings.chainNumber', {
                      chainId: activeNetwork.chainId,
                    })}
                  </span>
                </>
              ) : (
                activeNetwork?.label
              )}
            </span>
            <span className="shrink-0 text-xs text-brand-gray200">•</span>
            <span className="shrink-0 text-xs text-brand-gray200">
              {accountTypeLabel}
            </span>
          </div>

          <div id="qr-code">
            <QRCodeSVG
              value={address}
              bgColor="#fff"
              fgColor="#000"
              style={{
                height: '186px',
                width: '186px',
                padding: '6px',
                backgroundColor: '#fff',
                borderRadius: '10px',
              }}
            />
          </div>
          <div className="flex flex-wrap w-[60%]">
            <p
              className="mt-4 text-sm text-center"
              style={{ wordBreak: 'break-all' }}
            >
              {address}
            </p>
          </div>

          <div className="relative w-[96%] mt-6" id="copy-address-receive-btn">
            <Button
              variant="neutral"
              className="text-sm text-brand-royalblue"
              type="button"
              fullWidth={true}
              onClick={() => {
                if (p2mrAddressChain(address))
                  void publication.check().then((active) => {
                    if (active) copyText(address);
                  });
                else copyText(address);
              }}
            >
              <span className="text-xs">{t('buttons.copy')}</span>
            </Button>
          </div>
          {showBaseFunding && (
            <details className="w-[96%] mt-4 text-xs text-brand-gray200">
              <summary className="cursor-pointer text-white">
                {t('receive.getBaseEth')}
              </summary>
              <p className="my-2">{t('receive.externalFunding')}</p>
              <a
                className="block py-2 text-white underline"
                href="https://www.bitpont.com/swap/base/usdc/eth/#swap-workspace"
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('receive.swapBaseUsdc')}
              </a>
              <a
                className="block py-2 text-white underline"
                href="https://www.bitpont.com/bridge/polygon/usdc/base/eth/#bridgeTicket"
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('receive.bridgePolygonUsdc')}
              </a>
            </details>
          )}
        </div>
      ) : isAddressReady || timedOutScope === walletScope ? (
        <div className="flex flex-col items-center justify-center h-80 gap-4 px-6">
          <p role="alert" className="text-sm text-warning-error text-center">
            {t('receive.addressUnavailable')}
          </p>
          <Button
            variant="neutral"
            className="text-sm text-brand-royalblue"
            type="button"
            onClick={
              canRetryValidation ? retryValidation : () => navigate('/home')
            }
          >
            <span className="text-xs">
              {t(canRetryValidation ? 'receive.retry' : 'buttons.back')}
            </span>
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-center h-80" role="status">
          <div
            aria-hidden="true"
            className="animate-spin rounded-full h-16 w-16 border-t-2 border-b-2 border-brand-blue500"
          ></div>
          <span className="sr-only">{t('buttons.loading')}</span>
        </div>
      )}
    </>
  );
};
