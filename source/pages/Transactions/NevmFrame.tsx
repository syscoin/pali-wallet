import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, PageActionFooter } from 'components/index';
import { useController } from 'hooks/useController';
import { useQueryData } from 'hooks/useQuery';
import { APPROVAL_EVENT, FIREFOX_EVENT_PAGE } from 'utils/approvalClient';

import type { NevmFrameReview } from '../../wallet/nevmFrameService';

type Reply = {
  approved?: boolean;
  failed?: boolean;
  uncertain?: boolean;
  view?: NevmFrameReview;
};

function command(message: object) {
  return new Promise<Reply>((resolve, reject) => {
    let channel: MessageChannel | undefined;
    const timeout = setTimeout(() => finish(), 180000);
    function finish(reply?: Reply) {
      clearTimeout(timeout);
      channel?.port1.close();
      if (reply) resolve(reply);
      else reject(Error());
    }
    try {
      if (FIREFOX_EVENT_PAGE) {
        chrome.runtime.sendMessage(
          { ...message, type: APPROVAL_EVENT, waitForReply: true },
          (reply) => finish(chrome.runtime.lastError ? undefined : reply)
        );
        return;
      }
      const worker = navigator.serviceWorker?.controller;
      if (!worker) return finish();
      channel = new MessageChannel();
      channel.port1.onmessage = (event) => finish(event.data);
      worker.postMessage(message, [channel.port2]);
    } catch {
      finish();
    }
  });
}

export default function NevmFrame() {
  const { t } = useTranslation();
  const { isUnlocked, connectionUnavailable } = useController();
  const { eventName, host, approvalId } = useQueryData();
  const [view, setView] = useState<NevmFrameReview>();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (
      working.current ||
      !approvalId ||
      (!view && !password) ||
      !isUnlocked ||
      connectionUnavailable ||
      error
    )
      return;
    working.current = true;
    setBusy(true);
    setPassword('');
    try {
      const response = await command({
        eventName: eventName + '.' + host,
        approvalId,
        command: view ? { kind: 'approve' } : { kind: 'unlock', password },
      });
      if (!view && response?.view) {
        setView(response.view);
      } else if (view && response?.approved) {
        window.close();
      } else {
        if (!response?.failed || response.uncertain) throw Error();
        setError(
          'Unable to approve. Check your password, account and network, then request a new review.'
        );
      }
    } catch {
      setError(
        view &&
          (eventName === 'eth_sendTransaction' ||
            eventName === 'wallet_sendCalls')
          ? 'Submission status unknown. Check the Frame account before retrying.'
          : 'The review is unavailable. Close this window and request it again.'
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      autoComplete="off"
      onSubmit={submit}
      className="flex min-w-0 w-full flex-col gap-4 text-white"
    >
      <section className="min-w-0 rounded-xl border border-brand-blue600 bg-bkg-2 p-4">
        <h2 className="font-medium">
          {view?.title ||
            (eventName === 'personal_sign' ||
            eventName === 'eth_signTypedData_v4'
              ? 'Review a Frame signature'
              : eventName === 'wallet_sendCalls'
              ? 'Review a Frame batch'
              : eventName === 'eth_sendTransaction'
              ? 'Review a Frame transaction'
              : eventName === 'eth_requestAccounts' ||
                eventName === 'wallet_requestPermissions'
              ? 'Connect your Frame account'
              : 'Review a Bridge request')}
        </h2>
        {!view && (
          <p className="mt-2 break-all text-sm text-brand-gray200">{host}</p>
        )}
        <p className="mt-3 text-sm">
          {view?.description ||
            (eventName === 'personal_sign' ||
            eventName === 'eth_signTypedData_v4'
              ? 'Enter your Pali password to check the Frame owner. You will review the request before signing.'
              : 'Enter your Pali password to verify your Frame account. You can review the details before approving.')}
        </p>
      </section>
      {view ? (
        <dl className="min-w-0 space-y-3 text-sm">
          {view.rows.map(({ label, value }, index) => (
            <div key={index + label}>
              <dt className="text-brand-gray200">{label}</dt>
              <dd className="whitespace-pre-wrap break-all" dir="ltr">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        !error && (
          <label className="text-sm">
            {t('sentry.walletPassword')}
            <input
              type="password"
              autoComplete="current-password"
              disabled={busy}
              className="mt-2 min-h-11 w-full min-w-0 rounded-xl border border-fields-input-border bg-bkg-1 p-3"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        )
      )}
      <PageActionFooter error={error || undefined}>
        <div className="flex justify-center gap-3">
          <Button
            variant="secondary"
            type="button"
            disabled={busy}
            onClick={() => window.close()}
          >
            {t('buttons.cancel')}
          </Button>
          {!error && (
            <Button
              variant="primary"
              type="submit"
              loading={busy}
              disabled={
                busy ||
                (!view && !password) ||
                !isUnlocked ||
                connectionUnavailable
              }
            >
              {view?.button || 'Review'}
            </Button>
          )}
        </div>
      </PageActionFooter>
    </form>
  );
}
