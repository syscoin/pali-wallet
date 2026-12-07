import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { isSupportedSyscoinNetwork } from '../../shared/syscoinNetworkPolicy';
import { Button } from 'components/Button';
import { ChainIcon } from 'components/ChainIcon';
import { useQueryData } from 'hooks/index';
import { useController } from 'hooks/useController';
import { useToastFooter } from 'hooks/useToastFooter';
import { useUtils } from 'hooks/useUtils';
import { RootState } from 'state/store';
import { INetwork, INetworkType } from 'types/network';
import { dispatchBackgroundEvent } from 'utils/browser';
import { getChainIdPriority } from 'utils/chainIdPriority';
import {
  NETWORK_SWITCH_REVIEW_CHANGED,
  networkRegistrationFingerprint,
} from 'utils/networkRegistration';

import { useNetworkInfo } from './NetworkInfo';
import {
  getInitialNetworkSelection,
  isSameNetworkSelection,
  NetworkSelection,
} from './networkSelection';

interface INetworkListProps {
  disabledNetworkType?: string;
  forceNetworkType?: string;
  isTypeSwitch?: boolean;
}

export const NetworkList = ({
  disabledNetworkType,
  forceNetworkType,
  isTypeSwitch,
}: INetworkListProps) => {
  const { controllerEmitter } = useController();
  const { isBitcoinBased, activeNetwork } = useSelector(
    (state: RootState) => state.vault
  );
  const { t } = useTranslation();
  const { networks } = useSelector((state: RootState) => state.vaultGlobal);

  const { navigate, alert } = useUtils();
  const actionFooter = useToastFooter({ includeInFlow: true });

  // Get query data for external popup handling
  const queryData = useQueryData();
  const { host, eventName } = queryData;

  const [selectCurrentNetwork, setSelectCurrentNetwork] =
    useState<NetworkSelection | null>(() => {
      const initial = getInitialNetworkSelection(activeNetwork, isTypeSwitch);
      if (!initial) return null;
      const { current } = initial;
      const saved = networks[current.kind]?.[current.chainId];
      if (!saved) return initial;
      return isSameNetworkSelection(current, saved)
        ? {
            current: saved,
            expectedRegistration: networkRegistrationFingerprint(saved),
          }
        : null;
    });
  const selected = selectCurrentNetwork?.current;
  const savedSelection =
    selected && networks[selected.kind]?.[selected.chainId];
  const selectionChanged =
    !!selectCurrentNetwork &&
    networkRegistrationFingerprint(savedSelection) !==
      selectCurrentNetwork.expectedRegistration;
  const [selectedNetwork, setSelectedNetwork] = useState<INetworkType>(() => {
    // If this is a type switch, force the target network type
    if (isTypeSwitch && forceNetworkType) {
      return forceNetworkType === 'ethereum'
        ? INetworkType.Ethereum
        : INetworkType.Syscoin;
    }
    // Otherwise use current network type
    return isBitcoinBased ? INetworkType.Syscoin : INetworkType.Ethereum;
  });
  const [isLoading, setIsLoading] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const {
    networkThatNeedsChanging,
    networkDescription,
    selectedNetworkText,
    leftLogo,
    rightLogo,
  } = useNetworkInfo({ isBitcoinBased, selectedNetwork });

  // Check if tabs should be disabled
  const isUtxoDisabled = disabledNetworkType === 'syscoin';
  const isEvmDisabled = disabledNetworkType === 'ethereum';

  const seletedEvmButtonStyle =
    selectedNetwork === INetworkType.Ethereum ? 'opacity-100' : 'opacity-60';

  const seletedUtxoButtonStyle =
    selectedNetwork === INetworkType.Syscoin ? 'opacity-100' : 'opacity-60';

  const handleChangeNetwork = async (selection: NetworkSelection | null) => {
    if (isLoading || !selection || selectionChanged) return;
    const { current, expectedRegistration } = selection;
    try {
      setIsLoading(true);

      // Remove the timeout race condition - let the network switch take as long as it needs
      // The user can always navigate away or try a different network if it's taking too long
      await controllerEmitter(
        ['wallet', 'setActiveNetwork'],
        // Forced dapp type switches only need the committed network/account
        // state; balance refreshes continue independently in the background.
        expectedRegistration
          ? [current, false, expectedRegistration]
          : [current, false]
      );
      if (!mounted.current) return;

      // Reset loading state on success
      setIsLoading(false);
      if (isTypeSwitch) {
        // Then dispatch the background event
        if (host && eventName) {
          dispatchBackgroundEvent(`${eventName}.${host}`, null);
        }
        window.close();
        return;
      }

      // Navigate only after successful network change for regular navigation
      navigate('/home');
    } catch (networkError) {
      if (!mounted.current) return;
      console.error('Network change failed:', networkError);
      setIsLoading(false);

      // Get the error message
      const errorMessage = networkError?.message || 'Network change failed';

      // Ignore cancellation errors - these happen when switching networks rapidly
      // The new switch will continue in the background
      if (errorMessage === 'Network change cancelled') {
        console.log(
          'Previous network switch cancelled, new switch in progress'
        );
        return;
      }

      // Show appropriate error message based on the type of error
      if (errorMessage === NETWORK_SWITCH_REVIEW_CHANGED) {
        setSelectCurrentNetwork((previous) =>
          previous === selection ? null : previous
        );
        alert.error(t('settings.unknownNetwork'));
      } else if (
        errorMessage.includes('timeout') ||
        errorMessage.includes('timed out')
      ) {
        alert.error(t('switchNetworkPage.connectionTimedOut'));
      } else if (
        errorMessage.includes('rate limit') ||
        errorMessage.includes('429')
      ) {
        alert.error(t('switchNetworkPage.rateLimited'));
      } else {
        alert.error(
          networkError?.message || t('switchNetworkPage.changeFailed')
        );
      }

      // Don't navigate away on error, let user try again
    }
  };

  const newNetworks = useMemo(
    () =>
      // Always show networks based on selectedNetwork to allow switching between UTXO and EVM
      (selectedNetwork === INetworkType.Syscoin
        ? Object.values(networks.syscoin)
        : Object.values(networks.ethereum)
      ).filter(isSupportedSyscoinNetwork),
    [selectedNetwork, networks]
  );

  const sortedNetworks = useMemo(
    () =>
      newNetworks.sort(
        (a, b) => getChainIdPriority(a.chainId) - getChainIdPriority(b.chainId)
      ),
    [newNetworks]
  );

  const labelCounts = new Map<string, number>();
  for (const network of sortedNetworks)
    labelCounts.set(network.label, (labelCounts.get(network.label) || 0) + 1);

  return (
    <div className="mb-14">
      {/* Always show network type tabs so users can switch between UTXO and EVM */}
      <div className="flex pl-[20px] gap-2">
        <button
          type="button"
          aria-pressed={selectedNetwork === INetworkType.Syscoin}
          disabled={isUtxoDisabled}
          className={`bg-brand-blue500 text-base text-white ${seletedUtxoButtonStyle} min-h-11 px-[19px] py-2 rounded-t-[20px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-royalblue ${
            isUtxoDisabled
              ? 'opacity-30 cursor-not-allowed'
              : 'cursor-pointer hover:bg-brand-blue800'
          }`}
          onClick={() => {
            if (!isUtxoDisabled) {
              setSelectedNetwork(INetworkType.Syscoin);
              setSelectCurrentNetwork(null);
            }
          }}
        >
          UTXO {isUtxoDisabled && `(${t('components.current')})`}
        </button>
        <button
          type="button"
          aria-pressed={selectedNetwork === INetworkType.Ethereum}
          disabled={isEvmDisabled}
          className={`bg-brand-blue500 text-base text-white ${seletedEvmButtonStyle} min-h-11 px-[19px] py-2 rounded-t-[20px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-royalblue ${
            isEvmDisabled
              ? 'opacity-30 cursor-not-allowed'
              : 'cursor-pointer hover:bg-brand-blue800'
          }`}
          onClick={() => {
            if (!isEvmDisabled) {
              setSelectedNetwork(INetworkType.Ethereum);
              setSelectCurrentNetwork(null);
            }
          }}
        >
          EVM {isEvmDisabled && `(${t('components.current')})`}
        </button>
      </div>
      <div className="rounded-[20px] bg-brand-blue500 p-5 h-max w-full max-w-[22rem]">
        <div className="relative flex mb-4">
          {React.createElement(leftLogo, {
            className: 'relative z-[0px] w-10 h-10 flex-shrink-0',
          })}
          {React.createElement(rightLogo, {
            className: 'absolute top-[2px] left-8 z-[1px] w-10 h-10',
          })}
          <div className="flex flex-col ml-11">
            <h1 className="text-lg font-bold text-white">
              {networkThatNeedsChanging}
            </h1>
            <h1 className="text-xs font-light text-white">
              {networkDescription}
            </h1>
          </div>
        </div>
        <div className="flex flex-col mb-2">
          <p className="text-brand-gray200 text-xs font-medium mb-2">
            {selectedNetworkText}
          </p>
          {sortedNetworks.map((currentNetworks: INetwork) => {
            const isSelected =
              !selectionChanged &&
              isSameNetworkSelection(
                selectCurrentNetwork?.current,
                currentNetworks
              );
            const isActive = isSameNetworkSelection(
              activeNetwork,
              currentNetworks
            );
            const label =
              currentNetworks.label ||
              t('switchNetworkPage.chainFallback', {
                chainId: currentNetworks.chainId,
              });
            const identity =
              currentNetworks.label &&
              (labelCounts.get(currentNetworks.label) || 0) > 1
                ? `${
                    selectedNetwork === INetworkType.Syscoin ? 'UTXO' : 'EVM'
                  } · ${t('settings.chainNumber', {
                    chainId: currentNetworks.chainId,
                  })}`
                : '';

            return (
              <button
                key={`${currentNetworks.chainId}-${currentNetworks.url}`}
                type="button"
                aria-pressed={isSelected}
                title={identity ? `${label} (${identity})` : label}
                className={`${
                  isSelected ? 'bg-brand-blue800' : 'bg-brand-blue600'
                } mb-[2px] rounded-[10px] p-2 w-full min-h-11 min-w-0 text-left text-white text-sm font-normal transition-all cursor-pointer hover:bg-brand-blue800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-royalblue flex items-center justify-between gap-2`}
                onClick={() =>
                  setSelectCurrentNetwork({
                    current: currentNetworks,
                    expectedRegistration:
                      networkRegistrationFingerprint(currentNetworks),
                  })
                }
              >
                <span className="flex items-center gap-2 min-w-0 flex-1">
                  <ChainIcon
                    chainId={currentNetworks.chainId}
                    size={20}
                    networkKind={selectedNetwork}
                    className="flex-shrink-0"
                  />
                  <span className="flex items-center gap-2 flex-1 min-w-0">
                    {identity ? (
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{label}</span>{' '}
                        <span className="block text-xs leading-4 font-normal text-content-muted">
                          {identity}
                        </span>
                      </span>
                    ) : (
                      <span className="truncate">{label}</span>
                    )}
                    {isActive && (
                      <span className="text-xs text-green-400 flex-shrink-0">
                        ({t('components.activeStatus')})
                      </span>
                    )}
                  </span>
                </span>
                {isSelected && (
                  <span className="w-2 h-2 bg-green-400 rounded-full shrink-0" />
                )}
              </button>
            );
          })}
        </div>
        <div ref={actionFooter} className="mt-4">
          {selectionChanged && (
            <p role="status" className="mb-2 text-sm text-content-error">
              {t('settings.unknownNetwork')}
            </p>
          )}
          <Button
            variant="neutral"
            className="text-sm text-brand-royalblue"
            type="submit"
            disabled={!selectCurrentNetwork || selectionChanged || isLoading}
            onClick={() => handleChangeNetwork(selectCurrentNetwork)}
            loading={isLoading}
            fullWidth
          >
            {t('buttons.connect')}
          </Button>
        </div>
      </div>
    </div>
  );
};
