import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '../../components/Button/Button';
import {
  GuardianQrDisplay,
  GuardianQrInput,
} from '../../components/GuardianQr';
import { Icon, RightOutlined } from '../../components/Icon/Icon';

import type { GuardianView } from '../../shared/guardianPanel';

const focus =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-content-accent';

const icons = {
  'device-approval': 'device-approval',
  link: 'link',
  scan: 'scan',
  qr: 'qr-code',
  clock: 'clock',
  settings: 'settings',
  help: 'team',
} as const;

function addressText(value: string) {
  if (!/^0x[0-9a-f]{40}$/i.test(value)) return value;
  return (
    <>
      {value.slice(0, 22)}
      <wbr />
      {value.slice(22)}
    </>
  );
}

function ReviewRows({ rows }: { rows: GuardianView['rows'] }) {
  if (!rows?.length) return null;
  return (
    <dl className="divide-y divide-border-default rounded-card border border-border-default bg-surface-raised px-4">
      {rows.map(({ label, value, emphasis }, i) => {
        const hex = /^0x[0-9a-f]+$/i.test(value);
        return (
          <div
            key={i}
            className={
              hex || emphasis
                ? 'space-y-1 py-3'
                : 'flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5'
            }
          >
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd
              dir={hex ? 'ltr' : 'auto'}
              className={`min-w-0 whitespace-pre-wrap ${
                emphasis ? 'font-semibold' : ''
              } ${
                hex
                  ? 'font-mono leading-5'
                  : emphasis
                  ? 'text-base leading-6 tabular-nums'
                  : 'tabular-nums'
              }`}
            >
              {addressText(value)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function GuardianPanel<T>({ view }: { view: GuardianView<T> }) {
  const { t } = useTranslation();
  const prefix = useId();
  const { actions, busy, back, rows } = view;
  const technical = rows?.filter(
    (row) => row.technical && /^0x[0-9a-f]{64}$/i.test(row.value)
  );
  return (
    <section
      aria-labelledby={prefix}
      aria-busy={busy}
      className="mx-auto flex w-full min-w-0 max-w-md flex-col gap-4 text-left text-sm text-content-primary [overflow-wrap:anywhere] [container-type:inline-size]"
    >
      <header className="flex items-start gap-3 [@container(max-width:16em)]:grid [@container(max-width:16em)]:grid-cols-[1fr_auto] [@container(max-width:16em)]:gap-y-2">
        {back && (
          <button
            type="button"
            className={`grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface-raised text-brand-blue100 hover:bg-surface-elevated disabled:opacity-50 ${focus}`}
            disabled={busy}
            aria-label={t('buttons.back')}
            onClick={() => back()}
          >
            <Icon wrapperClassname="flex" name="arrow-left" size={18} />
          </button>
        )}
        <div className="min-w-0 flex-1 [@container(max-width:16em)]:col-span-full [@container(max-width:16em)]:row-start-2">
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
            <h2
              id={prefix}
              className="text-xl font-semibold leading-7 tracking-tight"
            >
              {view.title}
            </h2>
            {view.badge && (
              <span className="max-w-full rounded-full bg-surface-overlay px-2.5 py-1 text-xs font-medium text-brand-blue100">
                {view.badge}
              </span>
            )}
          </div>
          {view.subtitle && (
            <p className="mt-1 text-content-muted">{view.subtitle}</p>
          )}
        </div>
        {view.exit && !busy && (
          <button
            type="button"
            aria-label={t('guardianControls.exit')}
            onClick={view.exit}
            className={`grid [@container(max-width:16em)]:col-start-2 [@container(max-width:16em)]:justify-self-end h-11 w-11 shrink-0 place-items-center rounded-full text-content-muted hover:bg-surface-elevated ${focus}`}
          >
            <Icon wrapperClassname="flex" name="close" size={18} />
          </button>
        )}
        {busy && (
          <Icon
            name="loading"
            className="animate-spin text-content-accent [@container(max-width:16em)]:col-start-2 [@container(max-width:16em)]:justify-self-end"
            size={18}
          />
        )}
      </header>

      {view.notice && (
        <p
          role="status"
          className="rounded-field border-l-2 border-content-accent bg-surface-overlay px-3 py-2 text-brand-blue100"
        >
          {view.notice}
        </p>
      )}
      {view.error && (
        <p
          role="alert"
          className="rounded-field border-l-2 border-brand-red bg-surface-raised px-3 py-2 text-content-error"
        >
          {view.error}
        </p>
      )}

      <ReviewRows rows={rows?.filter((row) => !technical?.includes(row))} />
      {!!technical?.length && (
        <details key={view.rev ?? view.title} className="group">
          <summary
            className={`flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded-field px-1 font-medium text-brand-blue100 ${focus}`}
          >
            {t('guardianControls.details')}
            <RightOutlined
              aria-hidden="true"
              className="shrink-0 group-open:rotate-90"
            />
          </summary>
          <ReviewRows rows={technical} />
        </details>
      )}

      {view.fields?.map((field) => {
        const id = prefix + field.id;
        const attrs = {
          'aria-describedby': field.hint ? id + '-hint' : undefined,
          autoCapitalize: 'none',
          autoComplete: field.secret ? 'new-password' : 'off',
          autoCorrect: 'off',
          spellCheck: false,
          className: `w-full min-w-0 rounded-field border border-border-default bg-surface-raised px-3 py-3 font-normal text-content-primary placeholder:text-content-muted disabled:opacity-60 ${focus}`,
          disabled: busy,
          id,
          inputMode: field.numeric ? ('decimal' as const) : undefined,
          onChange: (
            e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
          ) => field.change(e.currentTarget.value),
          placeholder: field.placeholder,
          value: field.value,
        };
        return (
          <div key={field.id} className="flex min-w-0 flex-col gap-1.5">
            <label className="font-medium" htmlFor={id}>
              {field.label}
            </label>
            {field.multiline && !field.secret ? (
              <textarea {...attrs} rows={4} />
            ) : (
              <input {...attrs} type={field.secret ? 'password' : 'text'} />
            )}
            {field.hint && (
              <p id={id + '-hint'} className="text-xs text-content-muted">
                {field.hint}
              </p>
            )}
          </div>
        );
      })}

      {!!view.choices?.length && (
        <div className="space-y-2">
          {view.choices.map(({ label, detail, selected, run }, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={selected}
              disabled={busy}
              onClick={() => run()}
              className={`flex w-full min-w-0 items-center gap-3 rounded-card border px-4 py-3 text-left disabled:opacity-60 ${
                selected
                  ? 'border-content-accent bg-surface-elevated'
                  : 'border-border-default bg-surface-raised hover:bg-surface-elevated'
              } ${focus}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{label}</span>
                <span className="mt-1 block text-xs leading-5 text-content-muted">
                  {addressText(detail)}
                </span>
              </span>
              {selected && (
                <Icon name="check" size={20} className="text-brand-blue100" />
              )}
            </button>
          ))}
        </div>
      )}

      {!busy && view.display && <GuardianQrDisplay {...view.display} />}
      {!busy && view.scan && (
        <div className="[&>div>button]:min-h-[44px] [&>div>button]:rounded-full [&>div>button]:border [&>div>button]:border-border-default [&>div>button]:bg-surface-elevated [&>div>button]:px-3 [&>div>button]:font-semibold">
          <GuardianQrInput {...view.scan} />
        </div>
      )}

      {!!actions.length && (
        <div className="flex flex-wrap">
          {actions.map(
            ({ detail, label, run, style = 'primary', disabled, icon }, i) => {
              if (style === 'menu') {
                const description = prefix + '-menu-' + i;
                return (
                  <button
                    key={i}
                    type="button"
                    aria-label={label}
                    aria-describedby={detail ? description : undefined}
                    className={`flex min-h-12 w-full min-w-0 items-center gap-3 border-x border-t border-border-default bg-surface-raised px-4 py-3 text-left hover:bg-surface-elevated disabled:opacity-60 ${focus} ${
                      actions[i - 1]?.style !== 'menu'
                        ? 'mt-2 rounded-t-card'
                        : ''
                    } ${
                      actions[i + 1]?.style !== 'menu'
                        ? 'rounded-b-card border-b'
                        : ''
                    }`}
                    disabled={disabled || busy}
                    onClick={() => run()}
                  >
                    {icon && (
                      <Icon
                        name={icons[icon]}
                        wrapperClassname="flex shrink-0 items-center text-brand-blue100"
                        size={19}
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{label}</span>
                      {detail && (
                        <span
                          id={description}
                          className="mt-1 block text-xs leading-5 text-content-muted"
                        >
                          {detail}
                        </span>
                      )}
                    </span>
                    <RightOutlined
                      aria-hidden="true"
                      className="shrink-0 text-content-muted"
                    />
                  </button>
                );
              }
              return (
                <Button
                  key={i}
                  type="button"
                  width="full"
                  useDefaultWidth={style !== 'link'}
                  disabled={disabled || busy}
                  onClick={() => run()}
                  variant={
                    style === 'link'
                      ? 'unstyled'
                      : style === 'secondary'
                      ? 'ghost'
                      : style
                  }
                  className={`mt-2 !h-auto min-h-[44px] !scale-100 px-3 py-2 ${
                    style === 'link' ? 'min-w-32 flex-1 text-brand-blue100' : ''
                  } ${focus}`}
                >
                  {icon && (
                    <Icon
                      name={icons[icon]}
                      size={19}
                      wrapperClassname="flex shrink-0 items-center"
                    />
                  )}
                  <span className="min-w-0 whitespace-normal leading-5">
                    {label}
                  </span>
                </Button>
              );
            }
          )}
        </div>
      )}
    </section>
  );
}
