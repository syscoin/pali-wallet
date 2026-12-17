import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EVM_NETWORK_DEFINITIONS } from '../../shared/evmNetworks';
import { openGuardianPort } from '../../shared/guardianPort';
import { isNevmPayment, type NevmPayment } from '../../shared/nevmPayment';
import { Button } from 'components/Button/Button';
import { useUtils } from 'hooks/index';
import { useController } from 'hooks/useController';

import NevmFrameHistory from './NevmFrameHistory';
import type { NevmFrameReview } from '../../wallet/nevmFrameService';

const field =
  'mt-1 w-full rounded-field border border-border-default bg-surface-raised p-3';

export default function NevmWalletSend({
  draft,
  issue,
  chainId,
  prepare,
  onExit,
}: {
  chainId: 57 | 5700;
  draft: NevmPayment;
  issue(address: string): string | undefined;
  onExit(): void;
  prepare(): Promise<void>;
}) {
  const { t } = useTranslation();
  const symbol = chainId === 5700 ? 'tSYS' : 'SYS';
  const explorer = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === chainId
  )?.network.explorer;
  const { navigate } = useUtils();
  const { isUnlocked, connectionUnavailable } = useController();
  const [history, setHistory] = useState(false);
  const [recipient, setRecipient] = useState(draft.recipient);
  const [amount, setAmount] = useState(draft.amount);
  const [password, setPassword] = useState('');
  const [view, setView] = useState<NevmFrameReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hash, setHash] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const live = useRef<ReturnType<typeof openGuardianPort>>();
  const confirming = useRef(false);

  function close() {
    const port = live.current;
    live.current = undefined;
    port?.close();
  }
  function unavailable() {
    close();
    setBusy(false);
    setError(
      confirming.current
        ? 'Submission status unknown. Check your NEVM Frame account before retrying.'
        : 'Could not open the review. Check your password, network and Frame balance.'
    );
  }
  useLayoutEffect(() => {
    const hide = () => {
      if (document.hidden) {
        setPassword('');
        if (live.current) unavailable();
      }
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', hide);
      close();
    };
  }, []);

  const disabled = busy || !isUnlocked || connectionUnavailable;
  async function review(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || live.current || !password || document.hidden) return;
    setPassword('');
    const problem = !isNevmPayment({ recipient, amount })
      ? `Enter a nonzero NEVM address and a positive ${symbol} amount with up to 18 decimals.`
      : issue(recipient);
    if (problem) return setError(problem);
    setError('');
    setBusy(true);
    try {
      const port = openGuardianPort(unavailable);
      live.current = port;
      const details = await port.send({
        kind: 'review-frame',
        recipient,
        amount,
        password,
      });
      if (port !== live.current) return;
      if (details.infoOnly) close();
      setView(details);
      setBusy(false);
    } catch {
      unavailable();
    }
  }
  function unsent() {
    close();
    setBusy(false);
    setError(
      'Payment not submitted. Check your account and start a fresh review.'
    );
  }
  async function confirm() {
    const port = live.current;
    if (
      !port ||
      !view ||
      view.infoOnly ||
      disabled ||
      confirming.current ||
      document.hidden
    )
      return;
    confirming.current = true;
    setBusy(true);
    try {
      await prepare();
    } catch {
      return unsent();
    }
    if (live.current !== port || document.hidden) return unsent();
    try {
      const result = await port.send({ kind: 'confirm-frame' });
      if (port !== live.current) return;
      if (result?.unsent) return unsent();
      if (!/^0x[0-9a-fA-F]{64}$/.test(result?.hash)) throw Error();
      close();
      setHash(result.hash);
      setUncertain(result.uncertain === true);
      setBusy(false);
    } catch {
      unavailable();
    }
  }

  if (history)
    return (
      <NevmFrameHistory chainId={chainId} onExit={() => setHistory(false)} />
    );
  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-4 text-left text-sm text-content-primary">
      <h2 className="text-lg font-medium">
        {uncertain
          ? 'Submission status unknown'
          : hash
          ? 'Transaction submitted'
          : view?.title || `Send ${symbol} from Frame`}
      </h2>
      {uncertain && (
        <p role="alert">
          Check this transaction ID on NEVM before sending again.
        </p>
      )}
      {hash ? (
        <>
          <p role="status" className="break-all" dir="ltr">
            {hash}
          </p>
          {explorer && (
            <a
              className="underline"
              href={new URL('/tx/' + hash, explorer).href}
              target="_blank"
              rel="noopener noreferrer"
            >
              View transaction on NEVM explorer
            </a>
          )}
        </>
      ) : view ? (
        <>
          <p>{view.description}</p>
          <dl className="space-y-3">
            {view.rows.map(({ label, value }) => (
              <div key={label}>
                <dt className="text-content-muted">{label}</dt>
                <dd className="break-all" dir="ltr">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          {view.infoOnly ? (
            <Button type="button" onClick={() => setView(undefined)}>
              {t('buttons.back')}
            </Button>
          ) : (
            !error && (
              <Button
                type="button"
                loading={busy}
                disabled={disabled}
                onClick={confirm}
              >
                {view.button}
              </Button>
            )
          )}
        </>
      ) : (
        <form
          autoComplete="off"
          className="flex flex-col gap-4"
          onSubmit={review}
        >
          <p>
            Your NEVM Frame account pays the amount and network fee. It has its
            own address and balance.
          </p>
          <label>
            Recipient address (0x…)
            <input
              className={field}
              dir="ltr"
              required
              disabled={disabled}
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
            />
          </label>
          <label>
            Amount in {symbol}
            <input
              className={field}
              dir="ltr"
              inputMode="decimal"
              required
              disabled={disabled}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            {t('localPasskey.password')}
            <input
              className={field}
              type="password"
              autoComplete="current-password"
              required
              disabled={disabled}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <Button type="submit" loading={busy} disabled={disabled || !password}>
            Review payment
          </Button>
        </form>
      )}
      {(!view || hash || view.infoOnly || error) && (
        <Button
          type="button"
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            setPassword('');
            setHistory(true);
          }}
        >
          Recent Frame payments
        </Button>
      )}
      {error && (
        <p role="alert" className="text-content-error">
          {error}
        </p>
      )}
      <Button
        type="button"
        variant="ghost"
        disabled={busy && confirming.current}
        onClick={() =>
          confirming.current ? navigate('/home', { replace: true }) : onExit()
        }
      >
        {hash || (error && confirming.current)
          ? t('buttons.close')
          : t('buttons.cancel')}
      </Button>
    </section>
  );
}
