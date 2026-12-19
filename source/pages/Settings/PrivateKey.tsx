import { Form } from 'antd';
import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { isMnemonicPaymentAccount } from '../../wallet/accountRecords';
import { FiExternalLink as ExternalLinkIcon } from 'components/Icon/Icon';
import { Card, CopyCard, ValidatedPasswordInput } from 'components/index';
import { SecretCopyButton } from 'components/SecretCopyButton';
import { SecretQrDisplay } from 'components/SecretQrDisplay';
import { useAdjustedExplorer, useUtils } from 'hooks/index';
import { useController } from 'hooks/useController';
import { useSecretDisclosure } from 'hooks/useSecretDisclosure';
import { RootState } from 'state/store';
import { KeyringAccountType } from 'types/network';
import { ellipsis } from 'utils/index';

const PrivateKeyView = () => {
  const { controllerEmitter } = useController();
  const { t } = useTranslation();
  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork
  );
  const { accounts, activeAccount: activeAccountMeta } = useSelector(
    (state: RootState) => state.vault
  );
  const activeAccount = accounts[activeAccountMeta.type][activeAccountMeta.id];
  const isBitcoinBased = useSelector(
    (state: RootState) => state.vault.isBitcoinBased
  );
  const mnemonicPayment =
    !!activeAccount && isMnemonicPaymentAccount(activeAccount);
  const isHardwareAccount =
    activeAccountMeta.type === KeyringAccountType.Ledger ||
    activeAccountMeta.type === KeyringAccountType.Trezor ||
    activeAccountMeta.type === KeyringAccountType.SmartAccount;
  // Imported watch-only records deliberately have no encrypted private key.
  // Do not mistake a signing import's address-shaped xpub for watch-only.
  const isWatchOnlyAccount =
    activeAccountMeta.type === KeyringAccountType.Imported &&
    !activeAccount?.xprv;
  // A signing WIF import also stores its public address in xpub. Public
  // identifier shape is separate from private-key authentication capability.
  const isPublicAddress =
    activeAccountMeta.type === KeyringAccountType.Imported &&
    (!isBitcoinBased || activeAccount?.xpub === activeAccount?.address);
  const isPublicDescriptor =
    !!activeAccount?.xpub?.startsWith('p2mrw1:') ||
    (isWatchOnlyAccount && /^[a-z_]+\s*\(/i.test(activeAccount?.xpub || ''));

  const { useCopyClipboard, alert } = useUtils();

  const [isPrivateKeyVisible, setIsPrivateKeyVisible] =
    useState<boolean>(false);
  const [form] = Form.useForm();
  const keyContext = JSON.stringify([
    activeNetwork.chainId,
    activeNetwork.url,
    activeAccountMeta.type,
    activeAccountMeta.id,
    activeAccount?.address,
    activeAccount?.xpub,
  ]);
  const [copied, copyText, isCurrentCopy] = useCopyClipboard(1000, keyContext);
  const disclosure = useSecretDisclosure(keyContext, () => {
    setIsPrivateKeyVisible(false);
    form.resetFields();
  });
  const currentXprv = disclosure.secret;
  const isCurrentKeyValid = !!currentXprv;

  const getDecryptedPrivateKey = async (key: string) => {
    const privateKey = (await controllerEmitter(
      ['wallet', 'getPrivateKeyByAccountId'],
      [activeAccountMeta.id, activeAccountMeta.type, key]
    )) as string;

    return privateKey;
  };

  useEffect(() => {
    if (!copied) return;

    alert.info(t('settings.successfullyCopied'), undefined, isCurrentCopy);
  }, [copied, alert, t, isCurrentCopy]);

  // Password validation function for ValidatedPasswordInput
  const validatePassword = async (password: string) =>
    // Secret export already validates the password and enforces the persisted
    // attempt limit. A separate unlock would bypass that limit on failures.
    disclosure.read(() => getDecryptedPrivateKey(password));
  // Handle successful password validation
  const handleValidationSuccess = disclosure.accept;

  // Handle failed password validation
  const handleValidationError = () => {
    disclosure.reset();
    setIsPrivateKeyVisible(false);
  };

  const { url: activeUrl, explorer } = activeNetwork;

  const adjustedExplorer = useAdjustedExplorer(explorer);

  const url = isBitcoinBased ? activeUrl : adjustedExplorer;

  const property = isBitcoinBased && !isPublicAddress ? 'xpub' : 'address';
  const value =
    property === 'xpub' ? activeAccount?.xpub : activeAccount?.address;
  const copyPublicIdentifier = () => {
    if (value) void copyText(String(value));
  };

  const explorerLink = isBitcoinBased
    ? `${url}/${property}/${encodeURIComponent(value || '')}`
    : `${url}${property}/${value}`;

  return (
    <>
      {isBitcoinBased && !isWatchOnlyAccount && !isPublicAddress && (
        <Card type="info">
          <p>
            <b className="text-warning-info">{t('settings.forgetWarning')}: </b>
            {t('settings.thisIsYourAccountIndexer')} {activeAccount?.label},{' '}
            {t('settings.itIsntAReceivingAddress')}
          </p>
        </Card>
      )}

      {value && (isBitcoinBased || isWatchOnlyAccount) && (
        <CopyCard
          className="my-4 w-full md:max-w-md"
          onClick={copyPublicIdentifier}
          label={t(
            isPublicAddress
              ? 'settings.yourPublicAddress'
              : isPublicDescriptor
              ? 'settings.yourPublicDescriptor'
              : 'settings.yourXpub'
          )}
        >
          <p title={value}>{ellipsis(value, 4, 16)}</p>
        </CopyCard>
      )}

      {mnemonicPayment ? (
        <Card type="info" className="my-4">
          <p>{t('settings.phraseDerivedPaymentBackup')}</p>
        </Card>
      ) : isHardwareAccount ? (
        <Card type="info" className="my-4">
          <p>{t('settings.hardwareWalletPrivateKeyUnavailable')}</p>
        </Card>
      ) : isWatchOnlyAccount ? (
        <Card type="info" className="my-4">
          <p>{t('settings.watchOnlyNoPrivateKey')}</p>
        </Card>
      ) : (
        <Form
          key={keyContext}
          validateMessages={{ default: '' }}
          name="phraseview"
          form={form}
          className="w-full"
          autoComplete="off"
        >
          <ValidatedPasswordInput
            onValidate={validatePassword}
            onValidationSuccess={handleValidationSuccess}
            onValidationError={handleValidationError}
            onValidationReset={handleValidationError}
            placeholder={t('settings.enterYourPassword')}
            form={form}
            name="password"
            className="my-4"
            validationTrigger="submit"
          />
        </Form>
      )}

      {!mnemonicPayment && !isHardwareAccount && !isWatchOnlyAccount && (
        <>
          {/* Copy exports only the current authenticated, visibly revealed key. */}
          <div className="w-full md:max-w-md bg-bkg-4 border border-bkg-4 p-4 text-xs rounded-lg">
            <div className="flex items-center justify-between w-full">
              <p>{t('settings.yourPrivateKey')}</p>
              {isCurrentKeyValid && currentXprv && (
                <button
                  type="button"
                  onClick={() => setIsPrivateKeyVisible(!isPrivateKeyVisible)}
                  className="p-1 rounded hover:bg-gray-700 transition-colors duration-200"
                  title={t(
                    isPrivateKeyVisible ? 'buttons.hide' : 'buttons.show'
                  )}
                >
                  {isPrivateKeyVisible ? (
                    <img
                      className="w-[18px] max-w-none cursor-pointer hover:cursor-pointer z-20"
                      src="/assets/all_assets/visibleEye.svg"
                      alt={t('buttons.hide')}
                    />
                  ) : (
                    <img
                      className="w-[18px] max-w-none cursor-pointer hover:cursor-pointer z-20"
                      src="/assets/all_assets/notVisibleEye.svg"
                      alt={t('buttons.show')}
                    />
                  )}
                </button>
              )}
            </div>
            {currentXprv && isPrivateKeyVisible ? (
              <>
                <SecretQrDisplay
                  secret={currentXprv}
                  isCurrent={disclosure.isCurrent}
                >
                  <p className="font-mono break-all">{currentXprv}</p>
                </SecretQrDisplay>
                <SecretCopyButton
                  secret={currentXprv}
                  isCurrent={disclosure.isCurrent}
                  label={t('secretClipboard.copyKey')}
                />
              </>
            ) : (
              <p
                className={
                  isCurrentKeyValid ? 'select-none filter blur-sm' : ''
                }
              >
                ********...************
              </p>
            )}
          </div>
        </>
      )}

      {isBitcoinBased &&
        value &&
        !activeAccount?.xpub?.startsWith('p2mrw1:') && (
          <div className="w-full flex items-center justify-center text-brand-white hover:text-brand-deepPink100 my-6">
            <a
              href={explorerLink}
              target="_blank"
              className="flex items-center justify-center gap-x-2"
              rel="noreferrer"
            >
              <ExternalLinkIcon size={16} />
              <span className="font-normal font-poppins underline text-sm">
                {t('settings.seeOnExplorer')}
              </span>
            </a>
          </div>
        )}
    </>
  );
};

export default PrivateKeyView;
