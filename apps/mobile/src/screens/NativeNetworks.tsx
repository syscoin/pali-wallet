import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import type { TFunction } from 'i18next';
import { useNativeTranslation } from '../platform/localization';
import { IdleTextInput, IdlePressable } from './IdleActivityBoundary';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { rankChainSuggestions } from '../../../../source/shared/chainCatalogue';
import { withBundledNativeNetworkSuggestions, type NativeNetworkSuggestion } from '../custody/networkCatalogue';
import { createNativeNetwork, type NativeNetworkRegistration } from '../custody/networkContext';
import type { NativeNetworkSnapshot, NativeNetworkView } from '../custody/networkView';
import { NativeUtxoNetworkConflictError, type NativeNetworkSelectionReceipt } from '../custody/accounts';
import { Button, colors, Header, Notice, Screen, Text } from '../ui';
import { NetworkSourceSheet } from './NetworkSourceSheet';
import { isCustomUtxoNetworkId } from '../core/utxoNetworks';

function failure(error: unknown, t: TFunction): string {
  const code = error instanceof Error ? error.message : '';
  if (code === 'BUSY') return t('mobile.importAccount.busy');
  if (code === 'CANCELLED' || code === 'NOT_READY') return t('mobile.accounts.contextChanged');
  return t('mobile.networks.failed');
}

function NetworkOption<Id extends string>({ network, selected, busy, onSelect, onEdit }: {
  network: NativeNetworkSnapshot<Id>['networks'][number];
  selected: boolean;
  busy: boolean;
  onSelect(id: Id): Promise<void>;
  onEdit?: (network: NativeNetworkSnapshot<Id>['networks'][number]) => void;
}) {
  const { t } = useNativeTranslation();
  return <View style={[s.network, s.networkRow, selected && s.active]}><IdlePressable accessibilityRole="radio"
    accessibilityLabel={t('mobile.networks.networkLabel', { name: network.name, symbol: network.symbol, chain: network.registration ? t('mobile.networks.chainSuffix', { chainId: network.registration.chainId }) : '', testnet: network.testnet ? t('mobile.networks.testSuffix') : '', capability: network.canSign ? '' : t('mobile.networks.balanceSuffix') })}
    accessibilityState={{ checked: selected, disabled: busy }} aria-checked={selected} disabled={busy}
    onPress={() => { void onSelect(network.id); }}
    style={({ pressed }) => [s.networkSelect, pressed && s.pressed]}>
    <View style={s.details}><Text style={s.name} numberOfLines={2}>{network.name}</Text>
      <Text style={s.help} numberOfLines={2}>{network.symbol}{network.testnet ? ` · ${t('mobile.common.testNetwork')}` : ''}</Text>
      {network.registration && <Text style={s.help}>{t('mobile.networks.chain', { chainId: network.registration.chainId })}</Text>}
      {!network.canSign && <Text style={s.unavailable}>{t('mobile.networks.balanceOnly')}</Text>}
    </View>
    <View style={[s.check, selected && s.checked]}>
      {selected && <Text style={s.checkText}>✓</Text>}
    </View>
  </IdlePressable>{onEdit && <IdlePressable accessibilityRole="button" accessibilityLabel={t('mobile.networks.editLabel', { name: network.name, chain: network.registration ? t('mobile.networks.chainSuffix', { chainId: network.registration.chainId }) : '' })} disabled={busy} onPress={() => onEdit(network)} style={s.editNetwork}><Text style={s.more}>⋯</Text></IdlePressable>}</View>;
}

type CatalogueResult =
  | { status: 'loading' | 'unavailable' }
  | { status: 'ready'; chains: readonly NativeNetworkSuggestion[] };

function NetworkSuggestions({ query, onQuery, load, networks, busy, onChoose }: {
  query: string;
  onQuery(value: string): void;
  load: NonNullable<NativeNetworkView['loadCatalogue']>;
  networks: NativeNetworkSnapshot['networks'];
  busy: boolean;
  onChoose(chain: NativeNetworkSuggestion): void;
}) {
  const { t } = useNativeTranslation();
  const [result, setResult] = useState<CatalogueResult>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const searching = query.trim().length >= 2;
  useEffect(() => {
    if (!searching) return;
    let current = true;
    void load().then(
      (chains) => { if (current) setResult({ status: 'ready', chains }); },
      () => { if (current) setResult({ status: 'unavailable' }); }
    );
    return () => { current = false; };
  }, [attempt, load, searching]);
  const candidates = useMemo(() => {
    const saved = new Set(networks.map((network) => network.registration?.chainId));
    return withBundledNativeNetworkSuggestions(result.status === 'ready' ? result.chains : [], true)
      .filter((chain) => !saved.has(String(chain.chainId)));
  }, [networks, result]);
  const matches = useMemo(() => rankChainSuggestions(candidates, query), [candidates, query]);
  return <View style={s.field}>
    <IdleTextInput accessibilityLabel={t('mobile.networks.find')} placeholder={t('mobile.networks.searchPlaceholder')}
      placeholderTextColor={colors.muted} value={query} onChangeText={onQuery}
      maxLength={80} editable={!busy} autoCapitalize="none" autoCorrect={false}
      spellCheck={false} autoComplete="off" returnKeyType="search"
      onSubmitEditing={Keyboard.dismiss} style={s.search} />
    {searching && !busy && (result.status !== 'ready' || !matches.length) && (
      <Text accessibilityLiveRegion="polite" style={s.help}>
        {result.status === 'loading' ? t('mobile.networks.searching') : result.status === 'unavailable'
          ? t('mobile.networks.searchUnavailable')
          : t('mobile.networks.noSearchMatches')}
      </Text>
    )}
    {searching && !busy && result.status === 'unavailable' && (
      <IdlePressable accessibilityRole="button" onPress={() => {
        setResult({ status: 'loading' });
        void load(true).catch(() => undefined);
        setAttempt((previous) => previous + 1);
      }} style={s.retry}>
        <Text style={s.retryLabel}>{t('mobile.networks.retry')}</Text>
      </IdlePressable>
    )}
    {!busy && matches.map((chain) => (
      <IdlePressable key={chain.chainId} accessibilityRole="button"
        accessibilityLabel={t('mobile.networks.useLabel', { name: chain.name, symbol: chain.nativeCurrency.symbol, chainId: chain.chainId })}
        onPress={() => onChoose(chain)}
        style={({ pressed }) => [s.suggestion, pressed && s.pressed]}>
        <Text style={s.name} numberOfLines={2}>{chain.name}</Text>
        <Text style={s.help} numberOfLines={2}>
          {chain.nativeCurrency.symbol} · {t('mobile.networks.chain', { chainId: chain.chainId })}{chain.isTestnet ? ` · ${t('mobile.common.testNetwork')}` : ''}
        </Text>
      </IdlePressable>
    ))}
  </View>;
}

/** Switching requests a guarded context change; this screen never grants signing authority. */
export function NativeNetworks<Id extends string>({ controller, onBack, selection }: {
  controller: NativeNetworkView<Id>;
  onBack(): void;
  selection?: Readonly<{
    purpose: 'send' | 'receive';
    assertCurrent(): void;
    onSelected(receipt: NativeNetworkSelectionReceipt): void;
    balance?: Readonly<{ networkId: string; available?: string; loading: boolean }>;
    balances?: readonly Readonly<{ networkId: string; available: string; loading: boolean }>[];
  }>;
}) {
  const { t } = useNativeTranslation();
  const [query, setQuery] = useState('');
  const [catalogueQuery, setCatalogueQuery] = useState('');
  const [form, setForm] = useState<{ id?: string; utxo?: true; catalogueRevision?: number; contextRevision?: number;
    name: string; chainId: string; rpcUrl: string; symbol: string; testnet: boolean } | null>(null);
  const [ui, setUi] = useState<{ owner: NativeNetworkView<Id>; busy: boolean; error: string; switched?: NativeNetworkSelectionReceipt }>({
    owner: controller, busy: false, error: '',
  });
  // Reset during a controller replacement before committing its rendered children.
  // Object equality alone is insufficient when a retired controller returns later.
  if (ui.owner !== controller) {
    setUi({ owner: controller, busy: false, error: '' });
    setForm(null);
    setCatalogueQuery('');
  }
  const busy = ui.owner === controller && ui.busy;
  const error = ui.owner === controller ? ui.error : '';
  const working = useRef<object | null>(null);
  const lifetime = useRef({ alive: true, epoch: 0 });
  const latestBack = useRef(onBack);
  useLayoutEffect(() => { latestBack.current = onBack; }, [onBack]);
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const snapshot = useSyncExternalStore(subscribe, controller.getSnapshot, controller.getSnapshot);
  const switched = ui.owner === controller && ui.switched &&
    ui.switched.catalogueRevision === snapshot?.revision &&
    ui.switched.contextRevision === controller.getContextRevision() ? ui.switched.target.name : null;
  const discardForm = useCallback(() => {
    lifetime.current.epoch++;
    const cancel = working.current !== null;
    working.current = null;
    setUi({ owner: controller, busy: false, error: '' });
    setCatalogueQuery('');
    setForm(null);
    if (cancel) controller.cancel();
    Keyboard.dismiss();
  }, [controller]);
  const close = useCallback(() => {
    lifetime.current.epoch++;
    working.current = null;
    setUi({ owner: controller, busy: false, error: '' });
    controller.cancel();
    Keyboard.dismiss();
    latestBack.current();
  }, [controller]);
  useLayoutEffect(() => {
    const local = lifetime.current;
    local.alive = true; local.epoch++;
    working.current = null;
    return () => { local.alive = false; local.epoch++; working.current = null; controller.cancel(); };
  }, [controller]);
  const inForm = form !== null;
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inForm) discardForm(); else close();
      return true;
    });
    return () => back.remove();
  }, [close, discardForm, inForm]);

  const edit = (registration?: NativeNetworkRegistration) => {
    if (working.current) return;
    setUi({ owner: controller, busy: false, error: '' });
    setCatalogueQuery('');
    setForm(registration ? { ...registration } : { name: '', chainId: '', rpcUrl: 'https://', symbol: '', testnet: false });
  };

  const editUtxo = (network: NativeNetworkSnapshot<Id>['networks'][number]) => {
    if (working.current || !snapshot || !network.utxoEndpoint) return;
    setUi({ owner: controller, busy: false, error: '' });
    setCatalogueQuery('');
    setForm({ utxo: true, id: network.id, catalogueRevision: snapshot.revision, contextRevision: controller.getContextRevision(),
      name: network.name, rpcUrl: network.utxoEndpoint,
      chainId: '', symbol: network.symbol, testnet: network.testnet });
  };

  const editSaved = (network: NativeNetworkSnapshot<Id>['networks'][number]) => {
    if (network.registration) edit(network.registration);
    else editUtxo(network);
  };

  const chooseSuggestion = (chain: NativeNetworkSuggestion) => {
    if (!form || form.id || working.current) return;
    setUi({ owner: controller, busy: false, error: '' });
    setCatalogueQuery('');
    setForm({
      name: chain.name, chainId: String(chain.chainId), rpcUrl: chain.rpc[0].url,
      symbol: chain.nativeCurrency.symbol.toUpperCase(), testnet: chain.isTestnet,
    });
    Keyboard.dismiss();
  };

  const handleSelect = useCallback(async (id: Id) => {
    if (!snapshot || working.current || !lifetime.current.alive) return;
    try { selection?.assertCurrent(); } catch { return; }
    if (id === snapshot.selectedId) { if (selection) close(); return; }
    const contextRevision = controller.getContextRevision();
    const catalogueRevision = snapshot.revision;
    const epoch = lifetime.current.epoch;
    const operation = {};
    working.current = operation;
    setUi({ owner: controller, busy: true, error: '' }); Keyboard.dismiss();
    try {
      const receipt = await controller.select(id, contextRevision, catalogueRevision, () => {});
      if (working.current === operation && lifetime.current.alive && epoch === lifetime.current.epoch) {
        receipt.assertCurrent();
        if (selection) selection.onSelected(receipt);
        else setUi({ owner: controller, busy: false, error: '', switched: receipt });
      }
    }
    catch (cause) {
      // Accepted operations may revoke this screen. Only an unchanged context owns inline feedback.
      if (working.current === operation && lifetime.current.alive && epoch === lifetime.current.epoch &&
          controller.getContextRevision() === contextRevision && controller.getSnapshot()?.revision === catalogueRevision)
        setUi({ owner: controller, busy: false, error: failure(cause, t) });
    } finally {
      if (working.current === operation) {
        working.current = null;
        if (lifetime.current.alive && epoch === lifetime.current.epoch)
          setUi((previous) => previous.owner === controller ? { ...previous, busy: false } : previous);
      }
    }
  }, [controller, snapshot, t, selection, close]);

  const save = async (remove = false) => {
    if (!form || !snapshot || working.current) return;
    const remover = form.utxo ? controller.removeUtxo : controller.remove;
    const saver = form.utxo ? (form.id ? controller.editUtxo : controller.addUtxo) : controller.save;
    if (remove ? !form.id || !remover : !saver) return;
    if (form.utxo && form.id && !isCurrentUtxoEdit()) {
      setUi({ owner: controller, busy: false, error: t('mobile.networks.changed') });
      return;
    }
    const contextRevision = controller.getContextRevision();
    const catalogueRevision = snapshot.revision;
    const epoch = lifetime.current.epoch, operation = {};
    working.current = operation;
    setUi({ owner: controller, busy: true, error: '' }); Keyboard.dismiss();
    try {
      if (remove) {
        await remover!(form.id as Id, contextRevision, catalogueRevision);
      } else if (form.utxo) {
        const draft = { endpoint: form.rpcUrl.trim(), name: form.name.trim() };
        if (form.id) await controller.editUtxo!(form.id as Id, draft, contextRevision, catalogueRevision);
        else await controller.addUtxo!({ ...draft, explorer: '' }, contextRevision, catalogueRevision);
      } else {
        const chainId = form.chainId.trim();
        const registration = createNativeNetwork({ id: form.id ?? `custom:${chainId}`, name: form.name, kind: 'evm',
          chainId, slip44: 60, rpcUrl: form.rpcUrl.trim(), symbol: form.symbol, decimals: 18, testnet: form.testnet });
        await controller.save!(registration, contextRevision, catalogueRevision);
      }
      if (working.current === operation && lifetime.current.alive && epoch === lifetime.current.epoch) {
        setForm(null);
      }
    } catch (cause) {
      if (working.current === operation && lifetime.current.alive && epoch === lifetime.current.epoch &&
          controller.getContextRevision() === contextRevision && controller.getSnapshot()?.revision === catalogueRevision) {
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
        let message = form.utxo ? form.id ? code === 'UTXO_ENDPOINT_HAS_SAVED_TRANSFER'
          ? t('mobile.networks.savedTransfersEdit')
          : t('mobile.networks.invalidBlockbook')
          : t('mobile.networks.addBlockbook')
          : t('mobile.networks.invalidEvm');
        if (form.utxo && !form.id && !remove && cause instanceof NativeUtxoNetworkConflictError) {
          message = t('settings.utxoNetworkConflict', {
            networkType: cause.networkType,
            existingNetworkName: cause.existingNetworkName,
          });
        }
        if (form.utxo && remove) {
          message = code === 'ACCOUNT_NOT_REMOVABLE'
            ? t('mobile.networks.keepAccounts')
            : code === 'UTXO_NETWORK_HAS_SAVED_TRANSFER'
            ? t('mobile.networks.savedTransfersRemove')
            : t('mobile.networks.removeFailed');
        }
        setUi({ owner: controller, busy: false, error: message });
      }
    } finally {
      if (working.current === operation) {
        working.current = null;
        if (lifetime.current.alive && epoch === lifetime.current.epoch) setUi((previous) => previous.owner === controller ? { ...previous, busy: false } : previous);
      }
    }
  };
  const changeField = (key: 'name' | 'chainId' | 'rpcUrl' | 'symbol', value: string) => {
    if (working.current || key === 'name' && form?.utxo && form.id && !isCustomUtxoNetworkId(form.id)) return;
    setUi({ owner: controller, busy: false, error: '' });
    setCatalogueQuery('');
    setForm((old) => old && { ...old, [key]: key === 'symbol' ? value.toUpperCase() : value });
  };
  const field = (key: 'name' | 'chainId' | 'rpcUrl' | 'symbol', label: string) => <View style={s.field}>
    <Text style={s.help}>{label}</Text><IdleTextInput accessibilityLabel={label} value={form?.[key] ?? ''}
      onChangeText={(value) => changeField(key, value)} editable={!busy && !(key === 'chainId' && !!form?.id) &&
        !(key === 'name' && form?.utxo && !!form.id && !isCustomUtxoNetworkId(form.id))}
      autoCapitalize="none" autoCorrect={false} spellCheck={false} keyboardType={key === 'chainId' ? 'number-pad' : key === 'rpcUrl' ? 'url' : 'default'}
      maxLength={key === 'rpcUrl' ? 2048 : key === 'chainId' ? 16 : undefined} style={s.search} /></View>;

  const isCurrentUtxoEdit = () => form?.catalogueRevision !== undefined &&
    form.catalogueRevision === controller.getSnapshot()?.revision &&
    form.contextRevision === controller.getContextRevision();
  const search = query.trim().toLocaleLowerCase();
  const matches = snapshot?.networks.filter((network) =>
    (selection?.purpose !== 'send' || network.canSign) &&
    (!search || network.name.toLocaleLowerCase().includes(search) || network.symbol.toLocaleLowerCase().includes(search))) ?? [];
  if (selection) {
    const choices = [...matches].sort((left, right) => Number(right.id === snapshot?.selectedId) - Number(left.id === snapshot?.selectedId) || Number(left.testnet) - Number(right.testnet));
    return <NetworkSourceSheet purpose={selection.purpose} selectedId={snapshot?.selectedId ?? ''}
      options={choices.map(network => {
        const balance = network.id === snapshot?.selectedId && selection.balance?.networkId === network.id && selection.balance.available !== undefined
          ? selection.balance : selection.balances?.find(value => value.networkId === network.id) ?? (selection.balance?.networkId === network.id ? selection.balance : undefined);
        return { id: network.id, name: network.name, symbol: network.symbol, testnet: network.testnet, chainId: network.registration?.chainId,
          ...(balance ? { available: balance.available, loading: balance.loading } : {}) };
      })}
      busy={busy} error={error} onSelect={id => handleSelect(id as Id)} onClose={close} />;
  }
  return <SafeAreaView style={s.safeArea} edges={['top', 'bottom']}>
    <KeyboardAvoidingView style={s.safeArea} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen key={form ? 'network-form' : 'network-list'} gap={16} footer={form ? <>
        {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
        <Button title={form.utxo && form.id ? busy ? t('mobile.networks.saving') : t('mobile.networks.saveChanges') : busy ? t('mobile.networks.checking') : t('mobile.networks.save')} disabled={busy} onPress={() => { void save(); }} />
        <Button title={t('buttons.cancel')} variant="secondary" disabled={busy} onPress={discardForm} />
      </> : error ? (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Notice title={error} tone="red" />
        </View>
      ) : busy || switched ? (
        <View accessibilityLiveRegion="polite">
          {busy
            ? <Notice title={t('mobile.networks.switching')} body={t('mobile.networks.updating')} />
            : <Notice title={t('notifications.switchedTo', { network: switched })} />}
        </View>
      ) : undefined}>
        <Header title={form ? form.utxo ? (form.id ? t('mobile.networks.editUtxo') : t('mobile.networks.addUtxo')) : form.id ? t('mobile.networks.edit') : t('mobile.networks.add') : t('mobile.networks.title')} subtitle={form ? undefined : t('mobile.networks.choose')} onBack={form ? discardForm : close} />
        {form ? <>
          {!form.utxo && !form.id && snapshot && controller.loadCatalogue && (
            <NetworkSuggestions query={catalogueQuery} onQuery={setCatalogueQuery}
              load={controller.loadCatalogue} networks={snapshot.networks} busy={busy}
              onChoose={chooseSuggestion} />
          )}
          {field('name', form.utxo && !form.id ? t('mobile.networks.optionalName') : t('mobile.networks.name'))}
          {field('rpcUrl', form.utxo ? t('mobile.networks.blockbook') : t('mobile.networks.rpc'))}
          {!form.utxo && <>{field('chainId', t('mobile.networks.chainId'))}{field('symbol', t('mobile.networks.currency'))}
          <IdlePressable accessibilityRole="checkbox" accessibilityLabel={t('mobile.networks.testNetwork')}
            accessibilityState={{ checked: form.testnet, disabled: busy }} aria-checked={form.testnet} disabled={busy}
            onPress={() => setForm((value) => value && { ...value, testnet: !value.testnet })} style={s.testRow}>
            <Text style={{ flex: 1 }}>{form.testnet ? '✓ ' : ''}{t('mobile.networks.testNetwork')}</Text>
          </IdlePressable></>}
          {!form.utxo && <Text style={s.help}>{t('mobile.networks.rpcChanges')}</Text>}
          {form.id && (form.utxo ? isCustomUtxoNetworkId(form.id) && controller.removeUtxo : controller.remove) && <Button title={t('mobile.networks.remove')} variant="secondary" disabled={busy || form.id === snapshot?.selectedId} onPress={() => { void save(true); }} />}
          {form.id && (!form.utxo || isCustomUtxoNetworkId(form.id)) && form.id === snapshot?.selectedId && <Text style={s.help}>
            {form.utxo ? t('mobile.networks.removeUnused') : t('mobile.networks.switchBeforeRemove')}
          </Text>}
        </> : <>
        <IdleTextInput accessibilityLabel={t('mobile.networks.search')} placeholder={t('mobile.networks.search')} placeholderTextColor={colors.muted}
          value={query} onChangeText={setQuery} maxLength={80} editable={!busy} autoCapitalize="none" autoCorrect={false}
          spellCheck={false} autoComplete="off" style={s.search} />
        {!snapshot && !busy ? <Notice title={t('mobile.accounts.locked')} body={t('mobile.networks.unlock')} /> :
          !matches.length && !busy ? <Notice title={t('mobile.networks.noMatches')} body={t('mobile.networks.tryName')} /> :
          [false, true].map((testnet) => {
            const networks = matches.filter((network) => network.testnet === testnet);
            if (!networks.length) return null;
            return <View key={String(testnet)} style={s.section}>
              <Text style={s.sectionTitle}>{testnet ? t('mobile.networks.testnets') : t('mobile.networks.mainnets')}</Text>
              {testnet && <Text style={s.help}>{t('mobile.networks.testHint')}</Text>}
              {networks.map((network) => {
                const canEdit = network.registration ? controller.save : controller.editUtxo && network.utxoEndpoint;
                return <NetworkOption key={network.id} network={network}
                  selected={network.id === snapshot?.selectedId} busy={busy} onSelect={handleSelect} onEdit={!selection && canEdit ? editSaved : undefined} />;
              })}
            </View>;
          })}
          {!selection && controller.save && <Button title={t('mobile.networks.add')} variant="secondary" disabled={busy} onPress={() => edit()} />}
          {!selection && controller.addUtxo && <Button title={t('mobile.networks.addUtxo')} variant="secondary" disabled={busy} onPress={() => {
            setUi({ owner: controller, busy: false, error: '' });
            setForm({ utxo: true, name: '', rpcUrl: 'https://', chainId: '', symbol: '', testnet: false });
          }} />}
        </>}
        {typeof __DEV__ !== 'undefined' && __DEV__ && <Text style={s.buildLabel}>{t('mobile.common.development')}</Text>}
      </Screen>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
const s = StyleSheet.create({
  field: { gap: 6 },
  safeArea: { flex: 1, backgroundColor: colors.bg },
  search: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: 16, padding: 16, minHeight: 54, color: colors.text, fontSize: 16 },
  section: { gap: 10 }, sectionTitle: { fontSize: 14, fontWeight: '600', color: colors.muted },
  testRow: { minHeight: 48, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.border, borderRadius: 12, justifyContent: 'center' },
  network: { minHeight: 72, borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface },
  networkRow: { padding: 0, gap: 0 }, networkSelect: { flex: 1, minHeight: 72, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  suggestion: { minHeight: 50, justifyContent: 'center', gap: 3, borderRadius: 12, padding: 12, backgroundColor: colors.surface },
  retry: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 8 },
  retryLabel: { color: colors.blue, fontWeight: '600' },
  editNetwork: { minWidth: 44, minHeight: 60, alignItems: 'center', justifyContent: 'center' }, more: { color: colors.muted, fontSize: 24 },
  active: { borderColor: colors.blue }, pressed: { opacity: 0.7 }, details: { flex: 1, gap: 5 },
  name: { fontSize: 17, fontWeight: '600' }, help: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  unavailable: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: colors.blue, borderColor: colors.blue }, checkText: { color: colors.bg, fontSize: 16, fontWeight: '700' },
  error: { color: colors.red, fontSize: 14, lineHeight: 21 }, buildLabel: { color: colors.muted, fontSize: 11, textAlign: 'center' },
});
