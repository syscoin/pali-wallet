import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  isSentryRegistrationId,
  isSentryLinkedNode,
} from '../../shared/sentryNodeLookup';
import { Button, PageActionFooter } from 'components/index';
import { SentryNodeDetails } from 'components/TransactionDetails/SentryNodeDetails';
import { useController } from 'hooks/useController';
import { SENTRY_NETWORKS } from 'utils/sentry/network';
import type { SentryLinkApproval, SentrySettings } from 'utils/sentry/types';

import type { SentryNodeLinkResult } from '../../wallet/sentryNodeManagement';

export default function LinkSentryNode({
  settings,
  back,
  linked,
}: {
  back(): void;
  linked(): void;
  settings: SentrySettings;
}) {
  const { t } = useTranslation();
  const { controllerEmitter } = useController();
  const [id, setId] = useState('');
  const [review, setReview] = useState<SentryLinkApproval>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const locked = useRef(false);
  const pending = useRef<string>();
  const cancel = (approvalId: string) => {
    void controllerEmitter(['wallet', 'cancelSentryLink'], [approvalId]).catch(
      () => undefined
    );
  };
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (pending.current) cancel(pending.current);
    };
  }, []);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current) return;
    const proTxHash = id.trim().toLowerCase();
    if (!isSentryRegistrationId(proTxHash)) {
      setError(t('mobile.sentryViews.invalidRegistrationTransactionId'));
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        const value = (await controllerEmitter(
          ['wallet', 'reviewLocalSentryNode'],
          [proTxHash],
          30000,
          false
        )) as Partial<SentryLinkApproval>;
        if (
          typeof value?.id !== 'string' ||
          !value.id ||
          value.origin !== 'Pali' ||
          !isSentryLinkedNode(value.node) ||
          value.node.proTxHash !== proTxHash ||
          value.network !== settings.network ||
          value.serviceUrl !== settings.serviceUrl
        )
          throw new Error(t('sentry.unableToLinkNode'));
        if (!active.current) return cancel(value.id);
        pending.current = value.id;
        setReview(value as SentryLinkApproval);
      } else {
        const result = (await controllerEmitter(
          ['wallet', 'approveSentryLink'],
          [review.id],
          30000,
          false
        )) as Partial<SentryNodeLinkResult>;
        if (
          result?.linked !== true ||
          result.version !== 1 ||
          result.proTxHash !== proTxHash ||
          result.genesisHash !== SENTRY_NETWORKS[settings.network].genesisHash
        )
          throw new Error(t('sentry.unableToLinkNode'));
        pending.current = undefined;
        if (active.current) linked();
      }
    } catch {
      if (!active.current) return;
      if (pending.current) cancel(pending.current);
      pending.current = undefined;
      setReview(undefined);
      setError(
        t(
          'mobile.sentryViews.couldNotCompleteTheActionRefreshYourNodesOrStartANewReviewCheckServiceSettingsIfTheProblemContinues'
        )
      );
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <form
      onSubmit={submit}
      autoComplete="off"
      className="flex flex-col gap-5 text-left text-white"
    >
      <h2 className="font-medium">{t('mobile.sentryViews.linkANode')}</h2>
      {review ? (
        <>
          <SentryNodeDetails approval={review} />
          <p className="text-sm text-brand-gray200">
            {t('sentry.linkingSavesThisNodesPublicIdentityAndProtects')}
          </p>
        </>
      ) : (
        <>
          <label className="text-sm">
            {t('mobile.sentryViews.registrationTransactionId')}
            <input
              className="mt-2 min-h-11 w-full rounded-xl border border-fields-input-border bg-bkg-1 p-3 font-mono text-sm text-white"
              value={id}
              spellCheck={false}
              autoCapitalize="none"
              disabled={busy}
              onChange={(event) => {
                setId(event.currentTarget.value);
                setError('');
              }}
            />
          </label>
          <p className="text-sm text-brand-gray200">
            {t(
              'mobile.sentryViews.enterTheRegistrationTransactionIdPaliChecksItWithYourConfiguredSentryService'
            )}
          </p>
        </>
      )}
      <PageActionFooter error={error || undefined}>
        <div className="flex gap-3">
          <Button
            variant="secondary"
            fullWidth
            disabled={busy}
            type="button"
            onClick={back}
          >
            {t('buttons.cancel')}
          </Button>
          <Button
            variant="primary"
            fullWidth
            disabled={busy || !id.trim()}
            loading={busy}
            type="submit"
          >
            {t(review ? 'sentry.linkNode' : 'mobile.sentryViews.reviewNode')}
          </Button>
        </div>
      </PageActionFooter>
    </form>
  );
}
