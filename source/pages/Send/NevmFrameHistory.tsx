import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EVM_NETWORK_DEFINITIONS } from '../../shared/evmNetworks';
import { openGuardianPort } from '../../shared/guardianPort';
import { Button } from 'components/Button/Button';
import { useController } from 'hooks/useController';

import type { NevmHistoryItem } from '../../wallet/nevmFrameService';

const status = {
  unknown: 'Unknown',
  pending: 'Pending',
  included: 'Included · finality not checked',
  reverted: 'Reverted',
};

export default function NevmFrameHistory({
  chainId,
  onExit,
}: {
  chainId: 57 | 5700;
  onExit(): void;
}) {
  const { t } = useTranslation();
  const network = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === chainId
  )?.network;
  const { isUnlocked, isLoading, connectionUnavailable } = useController();
  const ready = isUnlocked && !isLoading && !connectionUnavailable;
  const [items, setItems] = useState<readonly NevmHistoryItem[]>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const live = useRef<ReturnType<typeof openGuardianPort>>();
  function close() {
    const port = live.current;
    live.current = undefined;
    port?.close();
  }
  useLayoutEffect(() => {
    const clear = () => {
      close();
      setPassword('');
      setItems(undefined);
      setBusy(false);
    };
    if (!ready) clear();
    const hide = () => {
      if (document.hidden) clear();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', clear);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', clear);
      close();
    };
  }, [ready]);

  async function load(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || !password || busy || live.current || document.hidden) return;
    setPassword('');
    setBusy(true);
    setError(false);
    let port: ReturnType<typeof openGuardianPort> | undefined;
    try {
      port = openGuardianPort();
      live.current = port;
      const rows = await port.send({ kind: 'frame-history', password });
      if (port === live.current && !document.hidden) setItems(rows);
    } catch {
      if (port === live.current) setError(true);
    } finally {
      if (port === live.current) {
        close();
        setBusy(false);
      }
    }
  }
  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-4 text-left text-sm text-content-primary">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-medium">Recent Frame payments</h2>
        <Button type="button" variant="ghost" onClick={onExit}>
          {t('buttons.back')}
        </Button>
      </div>
      <p>{network?.label} · Up to 30 encrypted records on this device.</p>
      {ready && items ? (
        <>
          {items.length === 0 ? (
            <p>No Frame payments saved here.</p>
          ) : (
            <p>
              Statuses can change. Unknown can mean you are offline. The payment
              may have gone through. Check its transaction ID before sending
              again.
            </p>
          )}
          <ol className="space-y-4">
            {items.map((item) => (
              <li
                key={item.id}
                className="space-y-2 rounded-field border border-border-default p-3"
              >
                <p className="break-all font-medium">
                  {item.amount} {item.symbol}
                </p>
                <p>{status[item.status]}</p>
                <p className="text-content-muted">
                  {new Date(item.createdAt).toLocaleString()}
                </p>
                <dl className="space-y-1">
                  <dt>Frame account</dt>
                  <dd dir="ltr" className="select-text break-all">
                    {item.sender}
                  </dd>
                  <dt>Recipient</dt>
                  <dd dir="ltr" className="select-text break-all">
                    {item.recipient}
                  </dd>
                  {item.fee && (
                    <>
                      <dt>Network fee</dt>
                      <dd>
                        {item.fee} {item.symbol}
                      </dd>
                    </>
                  )}
                  <dt>Transaction ID</dt>
                  <dd dir="ltr" className="select-text break-all">
                    {item.id}
                  </dd>
                </dl>
                {network && (
                  <a
                    className="inline-block underline"
                    href={new URL('/tx/' + item.id, network.explorer).href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View transaction on NEVM explorer
                  </a>
                )}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <form
          autoComplete="off"
          className="flex flex-col gap-4"
          onSubmit={load}
        >
          <label>
            {t('localPasskey.password')}
            <input
              type="password"
              className="mt-1 w-full rounded-field border border-border-default bg-surface-raised p-3"
              autoComplete="current-password"
              required
              disabled={!ready || busy}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert">
              Could not open your payments. Check your wallet and password.
            </p>
          )}
          <Button
            type="submit"
            disabled={!ready || busy || !password}
            loading={busy}
          >
            View payments
          </Button>
        </form>
      )}
    </section>
  );
}
