import { Form, Input } from 'antd';
import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { useNavigate, useLocation } from 'react-router-dom';

import { p2mrPaymentNetwork } from '../../shared/p2mrPaymentAddress';
import { usePaymentAccountType } from '../../shared/usePaymentAccountType';
import { Button, PageActionFooter } from 'components/index';
import { CreatedAccountSuccessfully } from 'components/Modal/WarningBaseModal';
import { useController } from 'hooks/useController';
import { usePageLoadingState } from 'hooks/usePageLoadingState';
import { RootState } from 'state/store';
import { INetworkType } from 'types/network';
import { navigateBack } from 'utils/navigationState';

const CreateAccount = () => {
  const [fresh, setFresh] = useState(false);
  const [address, setAddress] = useState<string | undefined>();
  const [loading, setLoading] = useState<boolean>(false);
  const [accountName, setAccountName] = useState<string>('');
  const [legacyIndex, setLegacyIndex] = useState('');
  const [error, setError] = useState<string>('');
  const creationPending = useRef(false);
  const { t } = useTranslation();
  const { controllerEmitter, handleWalletLockedError } = useController();
  const navigate = useNavigate();
  const location = useLocation();
  const smartAccountOnly = location.state?.smartAccountOnly === true;
  const { isContextChanging } = usePageLoadingState();
  const activeNetwork = useSelector(
    (state: RootState) => state.vault.activeNetwork
  );
  // Every EVM account in this wallet release uses the Frame account flow.
  const framesRequired = activeNetwork.kind === INetworkType.Ethereum;
  const isP2MRPaymentSupported =
    !smartAccountOnly &&
    activeNetwork.kind === INetworkType.Syscoin &&
    !!p2mrPaymentNetwork(activeNetwork);
  const checkActivation = useCallback(async () => {
    if (p2mrPaymentNetwork(activeNetwork) !== 'regtest') return false;
    const result = await controllerEmitter(['wallet', 'getP2MRPaymentActive']);
    if (typeof result !== 'boolean') throw new Error('Invalid P2MR status');
    return result;
  }, [activeNetwork, controllerEmitter]);
  const payment = usePaymentAccountType(
    isP2MRPaymentSupported
      ? JSON.stringify([activeNetwork.chainId, activeNetwork.url])
      : undefined,
    checkActivation
  );

  const onSubmit = async ({ label }: { label?: string }) => {
    if (
      framesRequired ||
      smartAccountOnly ||
      creationPending.current ||
      isContextChanging ||
      !payment.type
    )
      return;
    creationPending.current = true;
    setLoading(true);
    setError('');

    try {
      const { address: newAddress } = (await controllerEmitter(
        [
          'wallet',
          payment.type === 'ecdsa' && legacyIndex !== ''
            ? 'restoreLegacySyscoinAccount'
            : fresh &&
              payment.type === 'p2mr' &&
              p2mrPaymentNetwork(activeNetwork) === 'regtest'
            ? 'createP2MRPaymentAccount'
            : 'createAccount',
        ],
        [
          label?.trim() ? label : undefined,
          ...(payment.type === 'ecdsa' && legacyIndex !== ''
            ? [Number(legacyIndex)]
            : fresh &&
              payment.type === 'p2mr' &&
              p2mrPaymentNetwork(activeNetwork) === 'regtest'
            ? [true]
            : isP2MRPaymentSupported && payment.type === 'ecdsa'
            ? ['HDAccount', true]
            : []),
        ]
      )) as any;

      if (newAddress === '') navigateBack(navigate, location);
      else setAddress(newAddress);
    } catch (caughtError: any) {
      // Check if this is a wallet locked error and handle redirect
      const wasHandled = handleWalletLockedError(caughtError);
      if (!wasHandled) {
        setError(caughtError?.message || t('send.cantCompleteTxs'));
        // If not a wallet locked error, just log it since the original component
        // didn't have explicit error handling UI for create account failures
        console.error('Error creating account:', caughtError);
      }
    } finally {
      creationPending.current = false;
      setLoading(false);
    }
  };

  if (framesRequired || smartAccountOnly)
    return (
      <section className="space-y-3 text-center">
        <h2>Frame accounts</h2>
        <p>Creating a Frames account is not available in this build.</p>
        <Button type="button" onClick={() => navigateBack(navigate, location)}>
          {t('buttons.back')}
        </Button>
      </section>
    );

  return (
    <>
      {address ? (
        <CreatedAccountSuccessfully
          show={address !== ''}
          onClose={() => {
            setAddress('');
            navigateBack(navigate, location);
          }}
          title={t('settings.yourNewAccount')}
          phraseOne={`${accountName}`}
          phraseTwo={`${address}`}
        />
      ) : (
        <Form
          validateMessages={{ default: '' }}
          className="flex flex-col gap-8 items-center justify-center text-center w-full"
          name="newaccount"
          autoComplete="off"
          disabled={loading}
          onFinish={onSubmit}
        >
          <Form.Item
            name="label"
            className="w-full"
            hasFeedback
            rules={[
              {
                required: false,
                message: '',
              },
            ]}
          >
            <Input
              type="text"
              className="custom-input-normal relative"
              placeholder={`${t('settings.label')} (${t('settings.optional')})`}
              aria-label={`${t('settings.label')} (${t('settings.optional')})`}
              onChange={(e) => setAccountName(e.target.value)}
              id="account-name-input"
            />
          </Form.Item>

          {isP2MRPaymentSupported && (
            <fieldset
              className="w-full space-y-3 text-left"
              disabled={loading || isContextChanging}
            >
              <legend className="mb-2 font-medium">
                {t('settings.paymentAccountType')}
              </legend>
              {(['p2mr', 'ecdsa'] as const).map((type) => (
                <label key={type} className="flex items-center gap-3">
                  <input
                    type="radio"
                    name="paymentAccountType"
                    checked={payment.type === type}
                    onChange={() => payment.select(type)}
                  />
                  {type === 'p2mr' ? t('settings.p2mrRecommended') : 'ECDSA'}
                </label>
              ))}
              {payment.type === 'ecdsa' && (
                <label className="block text-sm">
                  {t('settings.legacySyscoinAccountIndex')}
                  <input
                    type="number"
                    min="0"
                    max="2147483647"
                    step="1"
                    value={legacyIndex}
                    onChange={(event) => setLegacyIndex(event.target.value)}
                    className="w-full"
                  />
                </label>
              )}
              {payment.activation !== 'active' && (
                <p role="status" className="text-sm text-brand-graylight">
                  {t(
                    payment.activation === 'checking'
                      ? 'buttons.loading'
                      : payment.activation === 'inactive'
                      ? 'settings.p2mrInactive'
                      : 'settings.p2mrAvailabilityUnknown'
                  )}
                </p>
              )}
              {payment.type === 'p2mr' &&
                p2mrPaymentNetwork(activeNetwork) === 'regtest' &&
                payment.activation === 'active' && (
                  <label>
                    <input
                      type="checkbox"
                      checked={fresh}
                      onChange={(e) => setFresh(e.target.checked)}
                    />
                    {t('privatePayment.freshWarning')}
                  </label>
                )}
              {payment.type === 'p2mr' &&
                !(fresh && p2mrPaymentNetwork(activeNetwork) === 'regtest') && (
                  <p className="text-sm text-brand-graylight">
                    {t('settings.createP2MRPaymentAccountDescription')}
                  </p>
                )}
            </fieldset>
          )}

          <PageActionFooter error={error}>
            <Button
              variant="neutral"
              className="text-sm text-brand-royalblue"
              type="submit"
              disabled={loading || isContextChanging || !payment.type}
              loading={loading}
              id="create-btn"
              fullWidth
            >
              {t('buttons.create')}
            </Button>
          </PageActionFooter>
        </Form>
      )}
    </>
  );
};

export default CreateAccount;
