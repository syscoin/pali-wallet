import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, PageActionFooter } from 'components/index';
import { useQueryData } from 'hooks/index';
import { useController } from 'hooks/useController';
import type { PqSignInChallenge } from '../../shared/pqSignIn';
import { dispatchBackgroundEvent } from 'utils/browser';

/** Experimental SHRINCS account approval. Returns consent, not a signature. */
export default function PqSignIn() {
  const { t } = useTranslation();
  const { controllerEmitter, connectionUnavailable, isUnlocked } =
    useController();
  const { pqSignInApprovalId: id, host, eventName } = useQueryData();
  const [approval, setApproval] = useState<PqSignInChallenge>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(false);
  const submitting = useRef(false);
  useEffect(() => {
    alive.current = true;
    setApproval(undefined);
    setError('');
    setPassword('');
    let current = true;
    if (typeof id === 'string')
      void controllerEmitter(['wallet', 'getPqSignInApproval'], [id])
        .then((value: PqSignInChallenge) => {
          if (current && value?.origin === host) setApproval(value);
        })
        .catch(() => {
          if (current) setError('This sign-in request is no longer available.');
        });
    return () => {
      current = false;
      alive.current = false;
    };
  }, [controllerEmitter, host, id]);

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      submitting.current ||
      !approval ||
      !password ||
      !isUnlocked ||
      connectionUnavailable ||
      eventName !== 'pqSignInApproved'
    )
      return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const confirmed = await controllerEmitter(
        ['wallet', 'approvePqSignIn'],
        [id, password],
        90000,
        false
      );
      if (!alive.current) return;
      if (confirmed !== true) throw new Error('PQ sign-in was not approved');
      dispatchBackgroundEvent(`${eventName}.${host}`, { approved: true });
      window.close();
    } catch {
      if (alive.current)
        setError(
          'Could not sign in. Close this window and request a new sign-in.'
        );
    } finally {
      if (alive.current) {
        setBusy(false);
        setPassword('');
      }
    }
  };
  return (
    <form
      onSubmit={confirm}
      autoComplete="off"
      className="flex flex-col gap-4 text-white"
    >
      {approval && (
        <section className="space-y-3 rounded-xl border border-brand-blue600 bg-bkg-2 p-4">
          <h2 className="font-medium">Post-quantum sign-in</h2>
          <p className="break-all font-medium">{approval.origin}</p>
          <p className="break-all font-mono text-xs">{approval.address}</p>
          <p>Syscoin regtest</p>
          <p className="text-sm">
            This reveals the account public key to this site. It does not spend
            funds or authorize a transaction.
          </p>
          <label className="block text-sm" htmlFor="pq-sign-in-password">
            {t('sentry.walletPassword')}
          </label>
          <input
            id="pq-sign-in-password"
            type="password"
            value={password}
            autoComplete="off"
            disabled={busy || submitting.current}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-brand-blue600 bg-bkg-1 p-2"
          />
        </section>
      )}
      <PageActionFooter error={error || undefined}>
        <div className="flex gap-3">
          <Button
            className="flex-1"
            type="button"
            onClick={() => window.close()}
          >
            {t('buttons.cancel')}
          </Button>
          <Button
            className="flex-1"
            type="submit"
            loading={busy}
            disabled={
              busy ||
              submitting.current ||
              !approval ||
              !password ||
              !isUnlocked ||
              connectionUnavailable
            }
          >
            {t('buttons.confirm')}
          </Button>
        </div>
      </PageActionFooter>
    </form>
  );
}
