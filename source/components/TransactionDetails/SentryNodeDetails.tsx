import React from 'react';
import { useTranslation } from 'react-i18next';

import type { SentryLinkApproval } from 'utils/sentry/types';

export function SentryNodeDetails({
  approval,
}: {
  approval: SentryLinkApproval;
}) {
  const { t } = useTranslation();
  return (
    <dl className="space-y-4 text-sm">
      <div>
        <dt className="text-brand-gray200">
          {t('sentry.networkAndTrustedSource')}
        </dt>
        <dd className="mt-1 break-all">
          {approval.network} · {approval.serviceUrl}
        </dd>
      </div>
      <div>
        <dt className="text-brand-gray200">{t('sentry.registeredNode')}</dt>
        <dd className="mt-1 break-all font-mono text-xs">
          {approval.node.proTxHash}
        </dd>
      </div>
      <div>
        <dt className="text-brand-gray200">{t('sentry.service')}</dt>
        <dd className="mt-1 break-all">{approval.node.service}</dd>
      </div>
      <div>
        <dt className="text-brand-gray200">{t('sentry.nEVMAddress')}</dt>
        <dd className="mt-1 break-all font-mono text-xs">
          {approval.node.nevmAddress || t('sentry.notRegistered')}
        </dd>
      </div>
      <div>
        <dt className="text-brand-gray200">{t('sentry.collateralOutpoint')}</dt>
        <dd className="mt-1 break-all font-mono text-xs">
          {approval.node.collateralOutpoint.txid}:
          {approval.node.collateralOutpoint.vout}
        </dd>
      </div>
    </dl>
  );
}
