import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { formatTokenUnits, parseErc20Text } from '../../shared/erc20';
import { selectActiveAccountAssets } from 'state/vault/selectors';
import { ellipsis } from 'utils/index';

import type { FrameTransfer } from '../../shared/evmHistory';

type FrameEvents = {
  account: string;
  chainId: number;
  transfers: readonly FrameTransfer[];
};

const FrameTransferLogs = ({ account, chainId, transfers }: FrameEvents) => {
  const { t } = useTranslation();
  const assets = useSelector(selectActiveAccountAssets)?.ethereum || [];
  const tokens = new Map<string, (typeof assets)[number] | undefined>();
  for (const asset of assets) {
    if (asset?.chainId !== chainId || typeof asset.contractAddress !== 'string')
      continue;
    const address = asset.contractAddress.toLowerCase();
    tokens.set(address, tokens.has(address) ? undefined : asset);
  }
  return (
    <>
      {transfers.map(({ contractAddress, from, logIndex, to, value }) => {
        const asset = contractAddress && tokens.get(contractAddress);
        let amount = t('assetTransfer.rawUnits') + ' · ' + value;
        if (!contractAddress) {
          amount =
            formatTokenUnits(value, 18) + (chainId === 5757 ? ' SYS' : ' TSYS');
        } else if (
          asset &&
          !asset.isNft &&
          (!asset.tokenStandard || asset.tokenStandard === 'ERC-20')
        ) {
          try {
            const precision =
              typeof asset.decimals === 'string' && /^\d+$/.test(asset.decimals)
                ? Number(asset.decimals)
                : asset.decimals;
            if (typeof precision === 'number')
              amount =
                formatTokenUnits(value, precision) +
                ' ' +
                parseErc20Text(asset.tokenSymbol, 'symbol');
          } catch {
            // Incomplete local metadata cannot assign a symbol or decimals to the receipt.
          }
        }
        const direction =
          from === to
            ? t('transactions.methodNames.transfer')
            : from === account
            ? t('send.sent')
            : t('send.received');
        return (
          <div
            key={logIndex}
            className="mb-2 p-2 bg-bkg-2 rounded text-xs text-white break-all"
          >
            <p className="font-semibold">
              {direction} · <bdi>{amount}</bdi>
            </p>
            {contractAddress && (
              <p>
                {t('assetTransfer.contract')}: {contractAddress}
              </p>
            )}
            <p>
              {t('send.from')}: {from}
            </p>
            <p>
              {t('send.to')}: {to}
            </p>
          </div>
        );
      })}
    </>
  );
};

interface ITransactionEventLogsProps {
  className?: string;
  frame?: FrameEvents;
  logs: any[];
}

export const TransactionEventLogs: React.FC<ITransactionEventLogsProps> = ({
  logs,
  frame,
  className = '',
}) => {
  const { t } = useTranslation();
  const validLogs = Array.isArray(logs)
    ? logs.filter(
        (log) =>
          log &&
          typeof log === 'object' &&
          !Array.isArray(log) &&
          typeof log.address === 'string'
      )
    : [];

  const presented =
    frame && new Set(frame.transfers.map((event) => event.logIndex));
  if (validLogs.length === 0) {
    return null;
  }

  return (
    <div className={`mt-4 ${className}`}>
      <p className="text-sm font-semibold text-white mb-2">
        {t('transactions.eventLogs')} ({validLogs.length})
      </p>
      <div className="max-h-40 overflow-y-auto">
        {frame && <FrameTransferLogs {...frame} />}
        {validLogs.map((log: any, index: number) =>
          presented?.has(Number(log.index ?? log.logIndex)) ? null : (
            <div key={index} className="mb-2 p-2 bg-bkg-2 rounded text-xs">
              <p className="text-brand-gray200">
                {t('transactions.log')} #{index + 1}
              </p>
              <p className="text-white break-all">
                {t('send.address')}: {ellipsis(log.address, 6, 4)}
              </p>
              {Array.isArray(log.topics) && log.topics.length > 0 && (
                <p className="text-white break-all mt-1">
                  {t('transactions.topics')}: {log.topics.length}
                </p>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
};
