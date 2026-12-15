import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import { guardianNetworkConfig } from '../../shared/guardianNetworkConfig';
import { canOpenGuardian, openGuardianPort } from '../../shared/guardianPort';
import { useGuardianPanel } from '../../wallet/useGuardianPanel';
import { Button } from 'components/Button/Button';
import { getWalletNavigationScope } from 'utils/navigationState';

import { GuardianPanel } from './GuardianPanel';

type Connection = Parameters<typeof useGuardianPanel>[0];
export type GuardianPayment = {
  amount?: string;
  asset: 'SYS' | 'zkSYS';
  recipient?: string;
};
type Props = { onExit?: () => void; payment?: GuardianPayment };

function GuardianSession({
  connection,
  onExit,
}: {
  connection: Connection;
  onExit(): void;
}) {
  const view = useGuardianPanel(connection, onExit);
  return <GuardianPanel view={view} />;
}

function GuardianUnlock({ payment, onExit }: Props) {
  const { t } = useTranslation();
  const active = useRef<ReturnType<typeof openGuardianPort>>();
  const [connection, setConnection] = useState<Connection>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const reset = useCallback(() => {
    const port = active.current;
    active.current = undefined;
    port?.close();
    setConnection(undefined);
    setPassword('');
    setBusy(false);
    setFailed(false);
  }, []);

  useLayoutEffect(() => {
    const hide = () => {
      if (document.hidden) reset();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', reset);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', reset);
      const port = active.current;
      active.current = undefined;
      port?.close();
    };
  }, [reset]);

  async function open(event: React.FormEvent) {
    event.preventDefault();
    if (!password || active.current || document.hidden) return;
    setPassword('');
    setFailed(false);
    setBusy(true);
    let port: typeof active.current;
    const fail = () => {
      if (port !== active.current) return;
      reset();
      setFailed(true);
    };
    try {
      port = openGuardianPort(fail);
      active.current = port;
      let initial = await port.send({ kind: 'unlock', password });
      if (payment && active.current === port)
        initial = await port.send({
          ...payment,
          op: 'compose',
          rev: initial.rev,
        });
      if (active.current === port) setConnection({ initial, ...port });
    } catch {
      fail();
    }
  }

  if (connection)
    return <GuardianSession connection={connection} onExit={onExit ?? reset} />;

  return (
    <form
      onSubmit={open}
      aria-busy={busy}
      className="mx-auto flex w-full max-w-md flex-col gap-4 text-left text-sm text-content-primary"
    >
      <p className="text-content-muted">
        {t(payment ? 'guardian.sendDescription' : 'guardian.description')}
      </p>
      <label className="flex flex-col gap-1.5 font-medium">
        {t('localPasskey.password')}
        <input
          type="password"
          autoComplete="current-password"
          className="w-full rounded-field border border-border-default bg-surface-raised px-3 py-3 font-normal focus-visible:outline focus-visible:outline-2 focus-visible:outline-content-accent"
          required
          value={password}
          disabled={busy}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
      </label>
      {failed && (
        <p role="alert" className="text-content-error">
          {t('guardian.failed')}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        fullWidth
        loading={busy}
        disabled={!password || busy}
      >
        {t('guardian.open')}
      </Button>
      {onExit && (
        <Button type="button" variant="ghost" onClick={onExit}>
          {t('buttons.cancel')}
        </Button>
      )}
    </form>
  );
}

export default function GuardianSettings(props: Props) {
  const { t } = useTranslation();
  const available = useSelector(canOpenGuardian);
  const scope = useSelector(() => getWalletNavigationScope());
  if (available && !guardianNetworkConfig())
    return <p role="status">{t('guardian.notReady')}</p>;
  return available ? (
    <GuardianUnlock key={scope.account + scope.network} {...props} />
  ) : (
    <p role="status">{t('guardian.unavailable')}</p>
  );
}
