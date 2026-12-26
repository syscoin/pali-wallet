import React, { useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import type { GuardianView } from '../../../../source/shared/guardianPanel';
import { useNativeTranslation } from '../platform/localization';
import { Button, Card, Icon, IconButton, Notice, Text, colors, styles } from '../ui';
import { GuardianQrDisplay, GuardianQrInput } from './GuardianQr';
import { IdlePressable, IdleTextInput } from './IdleActivityBoundary';

type ReviewRow = NonNullable<GuardianView['rows']>[number];

// A misplaced disclosure flag must never fold an address, amount or warning.
const isDetail = (row: ReviewRow) => row.technical && /^0x[0-9a-f]{64}$/i.test(row.value);

function reviewRow({ label, value, emphasis }: ReviewRow, i: number) {
  const format = /^0x[0-9a-f]+$/i.test(value) ? [s.code, /^0x[0-9a-f]{40}$/i.test(value) && s.address]
    : /^\d+(?:\.\d+)?(?: (?:SYS|zkSYS|SYS or zkSYS))?$/.test(value)
      ? [s.number, emphasis && s.amount, emphasis && value.length > 20 && s.precise]
      : emphasis && s.important;
  return <View key={i} accessible accessibilityLabel={label + '. ' + value} style={[s.item, i > 0 && s.divider]}>
    <Text style={s.muted}>{label}</Text>
    <Text selectable textBreakStrategy="simple" style={format}>{value}</Text>
  </View>;
}

function controls(actions: GuardianView['actions'], busy: boolean) {
  const items: React.ReactNode[] = [];
  let menu: React.ReactNode[] = [];
  actions.forEach(({ label, detail, style, run, disabled, icon }, i) => {
    const locked = busy || !!disabled;
    if (style !== 'menu') {
      items.push(<Button key={i} title={label} icon={icon} onPress={() => run()} disabled={locked} variant={style === 'link' ? 'quiet' : style} />);
      return;
    }
    const last = actions[i + 1]?.style !== 'menu';
    menu.push(<IdlePressable key={i} accessibilityRole="button" accessibilityLabel={detail ? label + '. ' + detail : label}
      accessibilityState={{ disabled: locked }} disabled={locked} onPress={() => run()}
      style={({ pressed }) => [styles.row, !detail && s.compact, !last && styles.rowBorder, pressed && s.pressed, locked && s.dim]}>
      {icon && <Icon name={icon} size={21} color={colors.blue} />}
      <View style={s.copy}>
        <Text style={s.label}>{label}</Text>
        {!!detail && <Text style={s.muted}>{detail}</Text>}
      </View>
      <Icon name="chevron-right" size={18} color={colors.muted} />
    </IdlePressable>);
    if (last) {
      items.push(<Card key={i}>{menu}</Card>);
      menu = [];
    }
  });
  return items;
}

export function GuardianPanel<T>({ view }: { view: GuardianView<T> }) {
  const { t } = useNativeTranslation();
  const { busy = false, back, rows = [] } = view;
  const revision = view.rev ?? rows;
  const [disclosed, setDisclosed] = useState<typeof revision>();
  const expanded = disclosed === revision;
  const details = rows.filter(isDetail);
  return <View style={s.panel} accessibilityState={{ busy }}>
    <View style={s.heading}>
      {back && <IconButton label={t('buttons.back')} disabled={busy} icon="arrow-left" onPress={() => back()} />}
      <View style={s.copy}>
        <View style={s.titleGroup}>
          <Text accessibilityRole="header" style={[s.title, back && s.stepTitle]}>{view.title}</Text>
          {view.badge && <Text style={s.badge}>{view.badge}</Text>}
        </View>
        {view.subtitle && <Text style={s.subtitle}>{view.subtitle}</Text>}
      </View>
      {view.exit && !busy && <IconButton label={t('guardianControls.exit')} icon="close" onPress={view.exit} />}
      {busy && <ActivityIndicator size="small" color={colors.blue} accessibilityLabel={t('buttons.loading')} />}
    </View>
    {view.notice && <Notice title={view.notice} announce />}
    {view.error && <Notice title={view.error} tone="red" announce />}
    {!!rows.length && <Card>
      {rows.filter(row => !isDetail(row)).map(reviewRow)}
      {!!details.length && <Button title={t('guardianControls.details')} variant="quiet" expanded={expanded}
        icon={expanded ? 'chevron-up' : 'chevron-down'} onPress={() => setDisclosed(expanded ? undefined : revision)} disabled={busy} />}
      {expanded && details.map(reviewRow)}
    </Card>}
    {view.fields?.map(field => <View key={field.id} style={s.field}>
      <Text style={s.label}>{field.label}</Text>
      <IdleTextInput
        accessibilityLabel={field.label} accessibilityHint={field.hint} editable={!busy} secureTextEntry={!!field.secret}
        multiline={!!field.multiline && !field.secret} keyboardType={field.numeric ? 'decimal-pad' : 'default'}
        autoCorrect={false} autoCapitalize="none" autoComplete="off" textContentType="none" importantForAutofill="no"
        style={[styles.input, field.multiline && !field.secret && s.multi]}
        value={field.value} placeholder={field.placeholder} placeholderTextColor={colors.muted} onChangeText={field.change} />
      {field.hint && <Text style={s.muted}>{field.hint}</Text>}
    </View>)}
    {!!view.choices?.length && <View style={s.group}>
      {view.choices.map(({ label, detail, selected, run }, i) =>
        <IdlePressable key={i} accessibilityRole="button" accessibilityLabel={label + '. ' + detail}
          accessibilityState={{ selected, disabled: busy }} aria-pressed={selected} disabled={busy} onPress={() => run()}
          style={({ pressed }) => [s.choice, selected && s.selected, (pressed || busy) && s.dim]}>
          <View style={s.copy}>
            <Text style={s.label}>{label}</Text>
            <Text style={/^0x[0-9a-f]{40}$/i.test(detail) ? [s.muted, s.code, s.address] : s.muted}>{detail}</Text>
          </View>
          {selected && <Icon name="check" color={colors.blue} size={22} />}
        </IdlePressable>)}
    </View>}
    {!busy && view.display && <GuardianQrDisplay {...view.display} />}
    {!busy && view.scan && <GuardianQrInput {...view.scan} />}
    {!!view.actions.length && <View style={s.group}>{controls(view.actions, busy)}</View>}
  </View>;
}

const s = StyleSheet.create({
  panel: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: 20 },
  heading: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  copy: { minWidth: 0, flex: 1, gap: 4 },
  titleGroup: { minHeight: 48, alignContent: 'center', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  title: { fontSize: 28, lineHeight: 35, fontWeight: '700', letterSpacing: -0.6, minWidth: 0, maxWidth: '100%' },
  stepTitle: { fontSize: 24, lineHeight: 31 },
  badge: { color: colors.blue, backgroundColor: colors.raised, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 16, fontSize: 13, lineHeight: 18, fontWeight: '600', overflow: 'hidden', maxWidth: '100%' },
  subtitle: { fontSize: 15, lineHeight: 22, color: colors.muted },
  muted: { fontSize: 13, lineHeight: 20, color: colors.muted },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  important: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  code: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 14, lineHeight: 21, writingDirection: 'ltr' },
  address: { maxWidth: 194 },
  number: { fontVariant: ['tabular-nums'], writingDirection: 'ltr' },
  amount: { fontSize: 22, lineHeight: 29, fontWeight: '700' },
  precise: { fontSize: 18, lineHeight: 25 },
  item: { minWidth: 0, gap: 4, paddingHorizontal: 16, paddingVertical: 12 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  field: { gap: 8 },
  multi: { minHeight: 108, textAlignVertical: 'top' },
  group: { gap: 12 },
  choice: { flexDirection: 'row', alignItems: 'center', minHeight: 72, gap: 12, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: colors.controlBorder, backgroundColor: colors.surface },
  selected: { borderColor: colors.blue, backgroundColor: colors.raised },
  compact: { minHeight: 56 },
  pressed: { backgroundColor: colors.raised },
  dim: { opacity: 0.6 },
});
