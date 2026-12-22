import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import {
  sentryKeyPublicIdentity,
  usesSentryP2MR,
} from '../../shared/sentryKeyIdentity';
import {
  CORE_OWNER_BACKUP_MAX,
  isCoreShrincsOwnerBackup,
} from '../../shared/sentryOwnerBackup';
import { sentrySetupUrl } from '../../shared/sentrySetup';
import {
  collateralUnits,
  withdrawalStatus,
} from '../../shared/sentryWithdrawal';
import { Button, PageActionFooter } from 'components/index';
import { useController } from 'hooks/useController';
import { RootState } from 'state/store';
import type { SentryCollateralReservation } from 'utils/sentry/collateral';
import {
  parseSentryKeyBatch,
  sentryImportTextLimit,
} from 'utils/sentry/importBatch';
import { getSentryNetwork } from 'utils/sentry/network';
import type { SentrySettings } from 'utils/sentry/types';

import LinkSentryNode from './LinkSentryNode';
import type {
  ColdReceipt,
  ColdResult,
  ColdReview,
} from '../../wallet/sentryColdWithdrawal';
import type {
  SentryAuthorityRole,
  SentryAuthorityScheme,
} from '@sidhujag/sysweb3-sentry';

const fieldClass =
  'mt-2 w-full min-w-0 min-h-11 rounded-xl border border-fields-input-border bg-bkg-1 p-3 text-sm text-white focus:border-fields-input-borderfocus';

const sameReservation = (
  first: SentryCollateralReservation,
  second: SentryCollateralReservation
) =>
  first.txid === second.txid &&
  first.vout === second.vout &&
  first.proTxHash === second.proTxHash &&
  first.pendingRegistration === second.pendingRegistration &&
  first.rolloverFor === second.rolloverFor;

/** Keys never enter Redux, navigation state, the dapp or analytics. */
const SentryKeys = () => {
  const { t } = useTranslation();
  const { controllerEmitter } = useController();
  const scope = useSelector((state: RootState) =>
    JSON.stringify({
      account: state.vault.activeAccount,
      wallet: state.vault.accounts?.HDAccount?.[0]?.xpub,
      network: state.vault.activeNetwork,
      slip44: state.vaultGlobal.activeSlip44,
    })
  );
  const network = useSelector((state: RootState) => state.vault.activeNetwork);
  const [settings, setSettings] = useState<SentrySettings>();
  const [readAttempt, setReadAttempt] = useState(0);
  const [mode, setMode] = useState<
    | 'list'
    | 'link'
    | 'generate'
    | 'export'
    | 'import'
    | 'service'
    | 'remove'
    | 'withdraw'
    | 'release'
  >('list');
  const [role, setRole] = useState<SentryAuthorityRole>('operator');
  const [scheme, setScheme] = useState<SentryAuthorityScheme>('shrincs-sha256');
  const [ownerMaster, setOwnerMaster] = useState(false);
  const ownerImport =
    ownerMaster && role === 'owner' && scheme === 'shrincs-sha256'
      ? { ownerMaster: true as const }
      : {};
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [importMode, setImportMode] = useState<'single' | 'batch'>('single');
  const [batchText, setBatchText] = useState('');
  const [showKeys, setShowKeys] = useState(false);
  const [password, setPassword] = useState('');
  const [backup, setBackup] = useState(false);
  const [shownBackup, setShownBackup] = useState<{
    scope: string;
    value: string;
  }>();
  useEffect(() => {
    if (mode !== 'export') return;
    let live = true;
    const close = () => {
      if (!live) return;
      inFlight.current = null;
      setBusy(false);
      setPassword('');
      setShownBackup(undefined);
      setMode('list');
    };
    const visibility = () => {
      if (document.hidden) close();
    };
    window.addEventListener('blur', close);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      live = false;
      window.removeEventListener('blur', close);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [mode]);
  const [serviceUrl, setServiceUrl] = useState('');
  const [feeLimit, setFeeLimit] = useState('100000');
  const [removeId, setRemoveId] = useState('');
  const [withdrawal, setWithdrawal] = useState<ColdReview>();
  const [release, setRelease] = useState<SentryCollateralReservation>();
  const [releaseAcknowledged, setReleaseAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const isImport = mode === 'import';
  const isRemoval = mode === 'remove';
  const isRelease = mode === 'release';
  const isList = mode === 'list';
  const setupUrl = sentrySetupUrl(settings);
  const isBatchImport = importMode === 'batch';
  const isSingleImport = importMode === 'single';
  const selectedRemovalKey = settings?.keys.find((key) => key.id === removeId);
  const batch = parseSentryKeyBatch(
    batchText,
    scheme,
    t('sentry.batchDefaultLabel'),
    ownerMaster
  );
  const canImport = isBatchImport
    ? batch.entries.length > 0 &&
      !batch.issues.length &&
      batch.entries.length + (settings?.keys.length || 0) <= 100
    : !!secret && !!label.trim();
  const owner = useRef(scope);
  const active = useRef(true);
  const inFlight = useRef<symbol | null>(null);
  owner.current = scope;

  let supported = true;
  try {
    getSentryNetwork(network);
  } catch {
    supported = false;
  }

  useEffect(() => {
    let cancelled = false;
    active.current = true;
    inFlight.current = null;
    setBusy(false);
    setSettings(undefined);
    setShownBackup(undefined);
    setMode('list');
    setSecret('');
    setBatchText('');
    setShowKeys(false);
    setPassword('');
    setBackup(false);
    setRemoveId('');
    setError('');
    setNotice('');
    if (supported)
      void controllerEmitter(['wallet', 'getSentrySettings'])
        .then((value: SentrySettings) => {
          if (cancelled || owner.current !== scope) return;
          setSettings(value);
          setServiceUrl(value.serviceUrl);
          setFeeLimit(value.maxFeeSatoshis);
        })
        .catch((reason) => {
          if (!cancelled && owner.current === scope)
            setError(reason.message || t('sentry.unableToLoadSentrySettings'));
        });
    return () => {
      cancelled = true;
      active.current = false;
    };
  }, [controllerEmitter, scope, supported, readAttempt]);

  const showWithdrawal = (receipt: ColdReceipt) => {
    setMode('list');
    setWithdrawal(undefined);
    setNotice(t(withdrawalStatus(receipt)) + ' · ' + receipt.txid);
  };
  const prepareWithdrawal = async (entry: SentryCollateralReservation) => {
    if (inFlight.current) return;
    const job = Symbol('withdraw');
    inFlight.current = job;
    setBusy(true);
    setError('');
    setNotice('');
    const live = () =>
      active.current && owner.current === scope && inFlight.current === job;
    try {
      const result = (await controllerEmitter(
        ['wallet', 'reviewSentryWithdrawal'],
        [entry],
        120000,
        false
      )) as ColdResult;
      if (!live()) return;
      if ('state' in result) return showWithdrawal(result);
      if (
        !result.id ||
        result.proTxHash !== entry.proTxHash ||
        result.network !== settings?.network
      )
        throw new Error();
      setWithdrawal(result);
      setReleaseAcknowledged(false);
      setMode('withdraw');
    } catch {
      if (live()) setError(t('sentry.withdrawUnavailable'));
    } finally {
      if (live()) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  };
  const back = () => {
    if (mode === 'withdraw') {
      void controllerEmitter(['wallet', 'cancelSentryWithdrawal']).catch(
        () => undefined
      );
      setWithdrawal(undefined);
    }
    setShownBackup(undefined);
    setMode('list');
    setSecret('');
    setBatchText('');
    setShowKeys(false);
    setPassword('');
    setBackup(false);
    setRemoveId('');
    setError('');
    setNotice('');
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlight.current || !password) return;
    const current = scope;
    const job = Symbol('sentry-settings-job');
    inFlight.current = job;
    setBusy(true);
    setError('');
    setNotice('');
    let importCommitted = false;
    let removedKeyId: string | undefined;
    let releasedReservation: SentryCollateralReservation | undefined;
    let savedPreferences:
      | Pick<SentrySettings, 'serviceUrl' | 'maxFeeSatoshis'>
      | undefined;
    const isCurrentJob = () =>
      active.current && owner.current === current && inFlight.current === job;
    const completionNotice = () =>
      mode === 'generate'
        ? t('sentry.keySaved')
        : isImport
        ? isBatchImport
          ? t('sentry.batchImported', { count: batch.entries.length })
          : t(
              role === 'operator'
                ? 'sentry.operatorKeyImportedSecurely'
                : 'sentry.keySaved'
            )
        : isRemoval
        ? t(
            'sentry.localOperatorKeyRemovedRegisteredCollateralRemainsProtected'
          )
        : isRelease
        ? t('sentry.collateralProtectionRemovedSpendingThisOutputWillStop')
        : t('sentry.trustedServiceSettingsSaved');
    try {
      if (mode === 'withdraw') {
        if (!withdrawal || !releaseAcknowledged) return;
        try {
          const result = (await controllerEmitter(
            ['wallet', 'confirmSentryWithdrawal'],
            [{ id: withdrawal.id, password, acknowledgeNodeStops: true }],
            180000,
            false
          )) as ColdReceipt;
          if (!isCurrentJob()) return;
          if (result.txid !== withdrawal.txid) throw new Error();
          showWithdrawal(result);
        } catch {
          if (isCurrentJob()) {
            setMode('list');
            setWithdrawal(undefined);
            setError(t('sentry.withdrawUnavailable'));
          }
        }
        return;
      }
      if (mode === 'export' && selectedRemovalKey) {
        const value = await controllerEmitter(
          ['wallet', 'exportSentryOwner'],
          [{ id: selectedRemovalKey.id, password }],
          180000,
          false
        );
        if (isCurrentJob() && !document.hidden) {
          if (!isCoreShrincsOwnerBackup(value))
            throw new Error(t('sentry.unableToCompleteSentryOperation'));
          setShownBackup({ scope: current, value });
        }
        return;
      }
      if (mode === 'generate') {
        await controllerEmitter(
          ['wallet', 'generateSentryOwner'],
          [{ label, password }],
          180000,
          false
        );
        importCommitted = true;
      } else if (isImport) {
        if (!backup)
          throw new Error(t('sentry.confirmThatYouHaveBackedUpThisOperator'));
        if (!canImport) throw new Error(t('sentry.fixBatchBeforeImport'));
        await controllerEmitter(
          ['wallet', isBatchImport ? 'importSentryKeys' : 'importSentryKey'],
          [
            isBatchImport
              ? {
                  role,
                  scheme,
                  ...ownerImport,
                  entries: batch.entries.map(
                    ({ label: entryLabel, secretKey }) => ({
                      label: entryLabel,
                      secretKey,
                    })
                  ),
                  password,
                }
              : {
                  role,
                  scheme,
                  label,
                  secretKey: secret,
                  password,
                  ...ownerImport,
                },
          ],
          180000,
          false
        );
        importCommitted = true;
        if (isCurrentJob()) {
          setBatchText('');
          setShowKeys(false);
        }
      } else if (mode === 'service') {
        const saved = ((await controllerEmitter(
          ['wallet', 'saveSentrySettings'],
          [{ serviceUrl, maxFeeSatoshis: feeLimit, password }],
          30000,
          false
        )) || {}) as Partial<NonNullable<typeof savedPreferences>>;
        const savedUrl = saved.serviceUrl;
        const savedFee = saved.maxFeeSatoshis;
        if (
          typeof savedUrl !== 'string' ||
          !savedUrl ||
          typeof savedFee !== 'string' ||
          !savedFee
        )
          throw new Error(t('sentry.unableToCompleteSentryOperation'));
        savedPreferences = {
          serviceUrl: savedUrl,
          maxFeeSatoshis: savedFee,
        };
      } else if (isRemoval) {
        if (!selectedRemovalKey)
          throw new Error(t('sentry.unableToLoadSentrySettings'));
        const removed = (await controllerEmitter(
          ['wallet', 'removeSentryKey'],
          [{ id: removeId, password }],
          30000,
          false
        )) as { removedKeyId?: unknown } | null;
        if (removed?.removedKeyId !== removeId)
          throw new Error(t('sentry.unableToCompleteSentryOperation'));
        removedKeyId = removeId;
      } else if (isRelease && release) {
        const released = (await controllerEmitter(
          ['wallet', 'releaseSentryCollateral'],
          [
            {
              reservation: release,
              password,
              acknowledgeNodeStops: releaseAcknowledged,
            },
          ],
          30000,
          false
        )) as SentryCollateralReservation | null;
        if (!released || !sameReservation(released, release))
          throw new Error(t('sentry.unableToCompleteSentryOperation'));
        releasedReservation = release;
      }
      if (!isCurrentJob()) return;
      if (savedPreferences)
        setSettings((previous) =>
          previous ? { ...previous, ...savedPreferences } : previous
        );
      if (removedKeyId) {
        setSettings((previous) =>
          previous
            ? {
                ...previous,
                keys: previous.keys.filter((key) => key.id !== removedKeyId),
              }
            : previous
        );
        setRemoveId('');
        setMode('list');
      }
      if (releasedReservation) {
        const released = releasedReservation;
        setSettings((previous) =>
          previous
            ? {
                ...previous,
                collateral: previous.collateral.filter(
                  (entry) => !sameReservation(entry, released)
                ),
              }
            : previous
        );
        setRelease(undefined);
        setReleaseAcknowledged(false);
        setMode('list');
      }
      if (isImport) setBackup(false);
      const value = (await controllerEmitter([
        'wallet',
        'getSentrySettings',
      ])) as SentrySettings;
      if (!isCurrentJob()) return;
      setSettings(value);
      setMode('list');
      setNotice(completionNotice());
    } catch (reason: any) {
      if (isCurrentJob()) {
        if (
          importCommitted ||
          removedKeyId ||
          releasedReservation ||
          savedPreferences
        ) {
          setMode('list');
          setNotice(completionNotice());
          setError(t('sentry.unableToLoadSentrySettings'));
        } else {
          setError(
            reason?.message || t('sentry.unableToCompleteSentryOperation')
          );
        }
      }
    } finally {
      if (inFlight.current === job) {
        inFlight.current = null;
        if (active.current && owner.current === current) {
          setBusy(false);
          setPassword('');
          setSecret('');
          if (!isImport || !isBatchImport || importCommitted) setBatchText('');
          setShowKeys(false);
          if (isImport) setBackup(false);
        }
      }
    }
  };

  const keyDetails = (key: SentrySettings['keys'][number]) => (
    <>
      <h3 className="break-words font-medium">{key.label}</h3>
      <p className="mt-1 text-xs text-brand-gray200">
        {key.scheme === 'bls-basic'
          ? t('sentry.legacyBLS')
          : key.scheme === 'secp256k1'
          ? t('sentry.secp256k1')
          : t('sentry.shrincsSha256')}{' '}
        · {t(`sentry.roles.${key.role}`)}
      </p>
      <p className="mt-3 break-all font-mono text-xs">
        {sentryKeyPublicIdentity(key)}
      </p>
    </>
  );
  const inputField = (
    labelText: string,
    value: string,
    update: (next: string) => void,
    attributes?: React.InputHTMLAttributes<HTMLInputElement>
  ) => (
    <label className="text-sm">
      {labelText}
      <input
        {...attributes}
        className={fieldClass}
        value={value}
        disabled={busy}
        onChange={(event) => update(event.target.value)}
      />
    </label>
  );

  if (!supported)
    return (
      <p role="status" className="p-4 text-sm">
        {t('sentry.switchToSyscoinMainnetOrSyscoinTestnetUTXO')}
      </p>
    );
  if (!settings)
    return (
      <div className="p-4 text-sm">
        <p role={error ? 'alert' : 'status'}>
          {error || t('sentry.loadingSentrySettings')}
        </p>
        {error && (
          <Button
            variant="secondary"
            fullWidth
            type="button"
            onClick={() => setReadAttempt((value) => value + 1)}
          >
            {t('receive.retry')}
          </Button>
        )}
      </div>
    );

  if (mode === 'link')
    return (
      <LinkSentryNode
        key={scope}
        settings={settings}
        back={back}
        linked={() => {
          back();
          setReadAttempt((value) => value + 1);
        }}
      />
    );

  return (
    <form
      onSubmit={submit}
      autoComplete="off"
      className="flex min-w-0 w-full flex-col gap-5 text-left text-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">
          {t(
            isList
              ? 'sentry.sectionTitle'
              : mode === 'withdraw'
              ? 'sentry.withdrawCollateral'
              : 'sentry.sentryAuthorityKeys'
          )}
        </h2>
        <span className="min-w-0 text-sm text-brand-gray200 [overflow-wrap:anywhere]">
          {network.label}
        </span>
      </div>
      {notice && (
        <p
          role="status"
          className="break-words rounded-lg bg-bkg-2 p-3 text-sm"
        >
          {notice}
        </p>
      )}
      {isList && (
        <>
          <section
            className="space-y-3"
            aria-label={t('sentry.protectedCollateral')}
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm text-brand-gray200">
                {t('sentry.protectedCollateral')}
              </h3>
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={() => setMode('link')}
              >
                {t('sentry.linkANode')}
              </Button>
            </div>
            {settings?.linkedNodes
              ?.filter(
                (node) =>
                  !settings.collateral.some(
                    ({ txid, vout }) =>
                      txid === node.collateralOutpoint.txid &&
                      vout === node.collateralOutpoint.vout
                  )
              )
              .map((node) => (
                <section
                  key={node.proTxHash}
                  className="min-w-0 rounded-xl border border-brand-blue600 p-4"
                >
                  <h3 className="font-medium">
                    {node.service || t('sentry.registeredNode')}
                  </h3>
                  <p className="select-all break-all text-xs">
                    {node.proTxHash}
                  </p>
                  <p className="select-all break-all text-xs">
                    {node.collateralOutpoint.txid}:
                    {node.collateralOutpoint.vout}
                  </p>
                </section>
              ))}

            {!settings?.collateral?.length && (
              <p className="mt-3 text-sm">
                {t('sentry.noLinkedCollateralInThisWallet')}
              </p>
            )}
            {settings?.collateral?.map((entry) => (
              <div
                key={`${entry.txid}:${entry.vout}`}
                className="mt-4 min-w-0 border-t border-brand-blue600 pt-4"
              >
                <p className="text-xs text-brand-gray200">{t('sentry.node')}</p>
                <p className="mt-1 break-all font-mono text-xs">
                  {entry.proTxHash || t('sentry.pendingRegistration')}
                </p>
                <p className="mt-3 text-xs text-brand-gray200">
                  {t('sentry.protectedOutpoint')}
                </p>
                <p className="mt-1 break-all font-mono text-xs">
                  {entry.txid}:{entry.vout}
                </p>
                {entry.proTxHash &&
                  settings.keys.some(
                    (k) =>
                      k.role === 'collateral' && k.scheme === 'shrincs-sha256'
                  ) && (
                    <Button
                      variant="secondary"
                      type="button"
                      className="mt-3"
                      fullWidth
                      disabled={busy}
                      onClick={() => void prepareWithdrawal(entry)}
                    >
                      {t('sentry.withdrawCollateral')}
                    </Button>
                  )}
                <button
                  type="button"
                  disabled={busy}
                  className="mt-2 min-h-11 rounded-lg px-3 text-sm text-warning-error hover:bg-bkg-2 focus-visible:outline focus-visible:outline-2"
                  onClick={() => {
                    setRelease(entry);
                    setReleaseAcknowledged(false);
                    setMode('release');
                    setError('');
                  }}
                >
                  {t('sentry.unlockCollateral')}
                </button>
              </div>
            ))}
          </section>
          <h3 className="border-t border-brand-blue600 pt-4 font-medium">
            {t('sentry.authorityKeys')}
          </h3>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              fullWidth
              type="button"
              onClick={() => {
                setMode('generate');
                setLabel(t('sentry.shrincsOwnerLabel'));
                setPassword('');
                setNotice('');
                setError('');
              }}
            >
              {t('sentry.createShrincsOwner')}
            </Button>
            <Button
              variant="secondary"
              fullWidth
              type="button"
              onClick={() => {
                setMode('import');
                setRole('operator');
                setOwnerMaster(false);
                setScheme('shrincs-sha256');
                setBackup(false);
                setLabel('');
                setSecret('');
                setBatchText('');
                setShowKeys(false);
                setImportMode('single');
                setPassword('');
                setError('');
                setNotice('');
              }}
            >
              {t('sentry.importSentryKey')}
            </Button>
            <Button
              variant="secondary"
              fullWidth
              type="button"
              onClick={() => {
                setServiceUrl(settings.serviceUrl);
                setFeeLimit(settings.maxFeeSatoshis);
                setMode('service');
                setError('');
              }}
            >
              {t('sentry.trustedDataService')}
            </Button>
          </div>
          {setupUrl ? (
            <div>
              <p className="mb-2 text-sm text-brand-gray200">
                {t('sentry.sentrySetupHelp')}
              </p>
              <a
                className="flex min-h-11 items-center justify-center rounded-xl bg-bkg-2 text-sm font-medium focus-visible:outline focus-visible:outline-2"
                href={setupUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('sentry.startSentryInSysnode')}
              </a>
            </div>
          ) : (
            <p className="text-sm text-brand-gray200">
              {t('sentry.useMatchingSentryDashboard')}
            </p>
          )}
          {!settings?.keys.length && (
            <p className="rounded-lg border border-brand-blue600 p-4 text-sm">
              {t('sentry.noSentryKeysImportedOnThisNetwork')}
            </p>
          )}
          {settings?.keys.map((key) => (
            <section
              key={key.id}
              className="min-w-0 border-t border-brand-blue600 pt-4"
            >
              {keyDetails(key)}
              <button
                type="button"
                aria-label={
                  usesSentryP2MR(key)
                    ? [t('transactions.copyAddress'), key.label].join(' · ')
                    : t('sentry.copyPublicKeyFor', { label: key.label })
                }
                className="mt-2 min-h-11 rounded-lg px-3 text-sm hover:bg-bkg-2 focus-visible:outline focus-visible:outline-2"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(sentryKeyPublicIdentity(key))
                    .then(
                      () =>
                        setNotice(
                          t(
                            usesSentryP2MR(key)
                              ? 'home.addressCopied'
                              : 'sentry.publicKeyCopied'
                          )
                        ),
                      () =>
                        setError(t('sentry.unableToCopyPublicKeyYouCanSelect'))
                    );
                }}
              >
                {t(
                  usesSentryP2MR(key)
                    ? 'transactions.copyAddress'
                    : 'sentry.copyPublicKey'
                )}
              </button>
              {key.ownerMaster && key.scheme === 'shrincs-sha256' && (
                <button
                  type="button"
                  className="mt-3 min-h-11 rounded-lg px-3 text-sm"
                  onClick={() => {
                    setRemoveId(key.id);
                    setShownBackup(undefined);
                    setMode('export');
                    setError('');
                  }}
                >
                  {t('sentry.revealOwnerBackup')}
                </button>
              )}
              <button
                type="button"
                className="mt-3 min-h-11 rounded-lg px-3 text-sm text-warning-error hover:bg-bkg-2 focus-visible:outline focus-visible:outline-2"
                onClick={() => {
                  setRemoveId(key.id);
                  setMode('remove');
                  setError('');
                }}
              >
                {t('sentry.removeLocalKey')}
              </button>
            </section>
          ))}
        </>
      )}
      {mode === 'generate' &&
        inputField(t('sentry.keyLabel'), label, setLabel, { maxLength: 80 })}
      {isImport && (
        <>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-2 text-sm">{t('sentry.importMode')}</legend>
            {(['single', 'batch'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={importMode === value}
                disabled={busy}
                className={`min-h-11 rounded-xl border p-2 text-sm focus-visible:outline focus-visible:outline-2 ${
                  importMode === value
                    ? 'border-brand-royalblue bg-bkg-2'
                    : 'border-brand-blue600'
                }`}
                onClick={() => {
                  setImportMode(value);
                  setSecret('');
                  setBatchText('');
                  setBackup(false);
                  setShowKeys(false);
                  setError('');
                }}
              >
                {t(
                  value === 'single' ? 'sentry.singleKey' : 'sentry.batchImport'
                )}
              </button>
            ))}
          </fieldset>
          <label className="text-sm">
            {t('sentry.keyRole')}
            <select
              aria-label={t('sentry.keyRole')}
              className={fieldClass}
              value={role}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.value as SentryAuthorityRole;
                setRole(next);
                setOwnerMaster(false);
                setScheme('shrincs-sha256');
                setSecret('');
                setBatchText('');
                setBackup(false);
              }}
            >
              <option value="operator">{t('sentry.operator')}</option>
              <option value="owner">{t('sentry.owner')}</option>
              <option value="voting">{t('sentry.voting')}</option>
              <option value="collateral">{t('sentry.collateral')}</option>
            </select>
          </label>
          <label className="text-sm">
            {t('sentry.keyType')}
            <select
              aria-label={t('sentry.keyType')}
              className={fieldClass}
              value={ownerMaster ? 'shrincs-owner-master' : scheme}
              disabled={busy}
              onChange={(e) => {
                const master = e.target.value === 'shrincs-owner-master';
                setScheme(
                  master
                    ? 'shrincs-sha256'
                    : (e.target.value as SentryAuthorityScheme)
                );
                setOwnerMaster(master);
                setSecret('');
                setBatchText('');
                setBackup(false);
              }}
            >
              {role === 'operator' ? (
                <option value="bls-basic">{t('sentry.legacyBLSBasic')}</option>
              ) : (
                <option value="secp256k1">{t('sentry.legacySecp256k1')}</option>
              )}
              <option value="shrincs-sha256">
                {t('sentry.shrincsSha256')}
              </option>
              {role === 'owner' && (
                <option value="shrincs-owner-master">
                  {t('sentry.shrincsSha256')} · {t('sentry.ownerMaster')}
                </option>
              )}
            </select>
          </label>
          {isSingleImport ? (
            inputField(
              t('sentry.keyLabel'),
              label,
              (value) => {
                setLabel(value);
                setBackup(false);
              },
              { maxLength: 80 }
            )
          ) : (
            <section className="min-w-0">
              <label className="block text-sm">
                {t('sentry.batchKeys')}
                <textarea
                  aria-label={t('sentry.batchKeys')}
                  className={`${fieldClass} min-h-36 font-mono text-xs ${
                    showKeys ? '' : '[-webkit-text-security:disc]'
                  }`}
                  rows={6}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={sentryImportTextLimit(ownerMaster)}
                  disabled={busy}
                  value={batchText}
                  onChange={(e) => {
                    setBatchText(e.target.value);
                    setBackup(false);
                  }}
                />
              </label>
              <button
                type="button"
                disabled={busy}
                className="mt-2 min-h-11 rounded-lg px-3 text-sm hover:bg-bkg-2 focus-visible:outline focus-visible:outline-2"
                onClick={() => setShowKeys(!showKeys)}
              >
                {t(
                  showKeys ? 'sentry.hidePrivateKeys' : 'sentry.showPrivateKeys'
                )}
              </button>
              <p className="mt-2 text-xs text-brand-gray200">
                {t('sentry.batchHelp')}
              </p>
              {!!batch.entries.length && (
                <div className="mt-3 rounded-xl border border-brand-blue600 p-3">
                  <p className="text-sm">
                    {t('sentry.batchCount', { count: batch.entries.length })}
                  </p>
                  <ol className="mt-2 space-y-1 text-xs text-brand-gray200">
                    {batch.entries.map((entry) => (
                      <li key={entry.line} className="break-words">
                        {entry.line}. {entry.label}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {batch.issues.map((issue) => (
                <p
                  key={`${issue.line}-${issue.reason}`}
                  role="alert"
                  className="mt-2 break-words text-xs text-warning-error"
                >
                  {t(`sentry.batchIssues.${issue.reason}`, {
                    line: issue.line,
                  })}
                </p>
              ))}
              {batch.entries.length + (settings?.keys.length || 0) > 100 && (
                <p role="alert" className="mt-2 text-xs text-warning-error">
                  {t('sentry.batchVaultLimit')}
                </p>
              )}
            </section>
          )}
          {isSingleImport &&
            inputField(
              t(
                role === 'collateral' && scheme === 'shrincs-sha256'
                  ? 'sentry.coldBackup'
                  : ownerMaster
                  ? 'sentry.ownerMaster'
                  : scheme === 'secp256k1'
                  ? 'sentry.sentryPrivateKeyHexOrWif'
                  : 'sentry.sentryPrivateKeyHex'
              ),
              secret,
              (value) => {
                setSecret(value);
                setBackup(false);
              },
              {
                type: 'password',
                autoComplete: 'new-password',
                spellCheck: false,
                // Leave room for one extra character so an oversized paste is rejected in full.
                maxLength:
                  ownerMaster ||
                  (scheme === 'shrincs-sha256' &&
                    (role === 'voting' || role === 'collateral'))
                    ? CORE_OWNER_BACKUP_MAX + 1
                    : 130,
              }
            )}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 min-h-5 min-w-5"
              checked={backup}
              disabled={busy}
              onChange={(e) => setBackup(e.target.checked)}
            />
            <span>
              {t(
                isBatchImport
                  ? 'sentry.batchBackup'
                  : 'sentry.iHaveASeparateBackupImportedSentryKeys',
                { count: batch.entries.length }
              )}
            </span>
          </label>
        </>
      )}
      {mode === 'service' && (
        <>
          <p className="text-sm text-brand-gray200">
            {t('sentry.thisServiceReportsRegisteredNodeStateAndActivation')}
          </p>
          {inputField(
            t('sentry.trustedHTTPSServiceOrigin'),
            serviceUrl,
            setServiceUrl,
            { type: 'url', placeholder: 'https://sysnode.info' }
          )}
          {inputField(
            t('sentry.maximumTransactionFeeSatoshis'),
            feeLimit,
            setFeeLimit,
            { inputMode: 'numeric' }
          )}
          <p className="text-xs text-brand-gray200">
            {t('sentry.onlyFixedReadonlySentryEndpointsAreUsedA')}
          </p>
        </>
      )}
      {isRemoval && (
        <>
          <p className="text-sm">
            {t('sentry.removeThisKeyFromTheLocalWalletThis')}
          </p>
          {selectedRemovalKey && (
            <section className="min-w-0 rounded-xl border border-warning-error p-4">
              {keyDetails(selectedRemovalKey)}
            </section>
          )}
        </>
      )}
      {mode === 'withdraw' && withdrawal && (
        <section className="space-y-3 text-sm">
          <p className="text-brand-gray200">{t('sentry.withdrawAmount')}</p>
          <p className="text-xl font-medium">
            {collateralUnits(withdrawal.amountSatoshis, withdrawal.network)}
          </p>
          <p className="select-all break-all font-mono">
            {withdrawal.recipient}
          </p>
          <p>
            {t('sentry.transactionFee')} ·{' '}
            {collateralUnits(withdrawal.feeSatoshis, withdrawal.network)}
          </p>
          <p className="text-xs text-brand-gray200">
            {t('sentry.registeredNode')}
          </p>
          <p className="select-all break-all font-mono text-xs">
            {withdrawal.proTxHash}
          </p>
          {withdrawal.resubmit && (
            <p className="select-all break-all text-xs">
              {t('sentry.withdrawRetry')} · {withdrawal.txid}
            </p>
          )}
          <label className="flex items-start gap-3 pt-3">
            <input
              type="checkbox"
              className="mt-1 min-h-5 min-w-5"
              checked={releaseAcknowledged}
              disabled={busy}
              onChange={(event) => setReleaseAcknowledged(event.target.checked)}
            />
            <span>{t('sentry.iIntendToStopThisNodeAndAllow')}</span>
          </label>
        </section>
      )}
      {isRelease && release && (
        <section className="rounded-xl border border-warning-error p-4">
          <h3 className="font-medium">{t('sentry.unlockThisCollateral')}</h3>
          <p className="text-sm text-brand-gray200">
            {t('sentry.moveColdCollateralHelp')}
          </p>
          <p className="mt-2 text-sm">
            {t('sentry.spendingThisOutputStopsTheSentryNodeAnd')}
          </p>
          <p className="mt-3 break-all font-mono text-xs">
            {release.txid}:{release.vout}
          </p>
          <label className="mt-4 flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 min-h-5 min-w-5"
              checked={releaseAcknowledged}
              disabled={busy}
              onChange={(e) => setReleaseAcknowledged(e.target.checked)}
            />
            <span>{t('sentry.iIntendToStopThisNodeAndAllow')}</span>
          </label>
        </section>
      )}
      {mode === 'export' && selectedRemovalKey && (
        <section className="min-w-0 rounded-xl border border-brand-blue600 p-4">
          {keyDetails(selectedRemovalKey)}
          <p className="mt-2 text-sm">{t('sentry.ownerBackupEffect')}</p>
          {shownBackup?.scope === scope && (
            <p className="mt-3 select-all break-all font-mono text-xs">
              {shownBackup.value}
            </p>
          )}
        </section>
      )}
      {!isList &&
        !(mode === 'export' && shownBackup) &&
        inputField(t('sentry.walletPassword'), password, setPassword, {
          type: 'password',
          autoComplete: 'current-password',
        })}
      <PageActionFooter error={error || undefined}>
        {isList && error && (
          <Button
            variant="secondary"
            type="button"
            onClick={() => setReadAttempt((value) => value + 1)}
          >
            {t('receive.retry')}
          </Button>
        )}
        {!isList && (
          <div className="flex flex-wrap gap-3">
            <Button
              variant="secondary"
              type="button"
              onClick={back}
              disabled={busy}
              className="flex-1"
            >
              {mode === 'export' && shownBackup
                ? t('sentry.hidePrivateKeys')
                : t('buttons.cancel')}
            </Button>
            {!(mode === 'export' && shownBackup) && (
              <Button
                variant="primary"
                type="submit"
                disabled={
                  busy ||
                  !password ||
                  (mode === 'generate' && !label.trim()) ||
                  (isRemoval && !selectedRemovalKey) ||
                  ((isRelease || mode === 'withdraw') &&
                    !releaseAcknowledged) ||
                  (isImport && (!canImport || !backup))
                }
                loading={busy}
                className="flex-1 [&_svg]:w-6"
              >
                {mode === 'withdraw'
                  ? t(
                      withdrawal?.resubmit
                        ? 'sentry.withdrawRetry'
                        : 'sentry.withdrawConfirm'
                    )
                  : mode === 'export'
                  ? t('sentry.revealOwnerBackup')
                  : isImport
                  ? t('buttons.import')
                  : isRemoval
                  ? t('buttons.remove')
                  : isRelease
                  ? t('sentry.unlockCollateral')
                  : t('buttons.save')}
              </Button>
            )}
          </div>
        )}
      </PageActionFooter>
    </form>
  );
};

export default SentryKeys;
