import { useLayoutEffect, useMemo, useReducer } from 'react';
import { useTranslation } from 'react-i18next';

import { findLocalEvmRecipientChoices } from '../shared/evmRecipientChoices';

import type { GuardianView } from '../shared/guardianPanel';
import type { GuardianQrInputProps } from '../shared/useGuardianQr';

type Connection = {
  close(): void;
  initial: unknown;
  send(command: Record<string, unknown>): Promise<unknown>;
};
type Wire = Pick<
  GuardianView,
  'title' | 'subtitle' | 'notice' | 'badge' | 'error' | 'rows'
> & {
  actions: Omit<GuardianView['actions'][number], 'run'>[];
  back?: true;
  choices?: Omit<NonNullable<GuardianView['choices']>[number], 'run'>[];
  display?: { frames: string[]; label: string };
  fields?: (Omit<NonNullable<GuardianView['fields']>[number], 'change'> & {
    accountPicker?: true;
  })[];
  rev: number;
  scan?: {
    instructions: string;
    liveOnly?: true;
    scope: string;
    title: string;
  };
};

function page(value: unknown) {
  const view = value as Wire;
  if (!Number.isSafeInteger(view?.rev) || !Array.isArray(view.actions))
    throw Error('Invalid Guardian review');
  return {
    view,
    rev: view.rev,
    values: Object.fromEntries(
      (view.fields ?? []).map((f) => [f.id, f.value ?? ''])
    ),
  };
}

export function useGuardianPanel(
  connection: Connection,
  onExit: () => void
): GuardianView {
  const { t } = useTranslation();
  const [, render] = useReducer((n: number) => n + 1, 0);
  // Every callback belongs to one authenticated connection and one review.
  // Retire it synchronously before another input event can reuse its values.
  const session = useMemo(
    () => ({
      live: true,
      current: page(connection.initial),
      busy: false,
      queue: Promise.resolve(),
      exit: onExit,
    }),
    [connection]
  );
  useLayoutEffect(() => {
    session.live = true;
    return () => {
      session.live = false;
    };
  }, [session]);
  useLayoutEffect(() => {
    session.exit = onExit;
  }, [session, onExit]);

  const { current } = session;
  const { view, values } = current;
  const { scan, display } = view;
  const isCurrent = () => session.live && session.current === current;
  function exit() {
    if (!isCurrent()) return;
    session.live = false;
    session.exit();
  }
  function replace(value: unknown) {
    if (!isCurrent()) return;
    session.current = page(value);
    session.busy = false;
    render();
  }
  function enqueue<T>(task: () => Promise<T>) {
    const result = session.queue.then(task);
    session.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
  function run(op: 'action' | 'choice' | 'back', index?: number) {
    if (!isCurrent() || session.busy) return;
    session.busy = true;
    const command =
      op === 'back' ? { op } : { op, index, values: { ...values } };
    for (const field of view.fields ?? [])
      if (field.secret) values[field.id] = '';
    render();
    void enqueue(async () => {
      if (isCurrent())
        replace(await connection.send({ ...command, rev: current.rev }));
    }).catch(exit);
  }

  // A camera may report the same code every frame. Bound pending work to a
  // single packet and reset the worker reader on the first part of each scan.
  const createReader = useMemo<GuardianQrInputProps<unknown>['createReader']>(
    () => (done) => {
      const parts = new Set<string>();
      let closed = false;
      return {
        close() {
          closed = true;
          parts.clear();
        },
        async push(part) {
          if (closed || !isCurrent() || session.busy || parts.has(part)) return;
          if (part.length > 920 || parts.size >= 24)
            throw Error('Invalid QR code');
          const first = !parts.size;
          parts.add(part);
          return enqueue(async () => {
            if (closed || !isCurrent() || session.busy) return;
            const reply = await connection.send({
              rev: current.rev,
              op: 'scan',
              part,
              ...(first ? { reset: true } : {}),
            });
            if (!isCurrent()) return;
            if (
              reply &&
              typeof reply === 'object' &&
              'received' in reply &&
              'total' in reply
            )
              return {
                received: Number(reply.received),
                total: Number(reply.total),
              };
            if (!closed && !session.busy) {
              done(reply);
              return;
            }
            // A final scan can advance the controller before Start over or Back
            // reaches it. Reopen that same scan before dispatching queued input.
            try {
              const restored = page(
                await connection.send({
                  rev: page(reply).rev,
                  op: 'rescan',
                })
              );
              if (!scan || restored.view.scan?.scope !== scan.scope)
                throw Error('Guardian scan changed');
              current.rev = restored.rev;
            } catch {
              exit();
            }
          });
        },
      };
    },
    [session, current]
  );

  const fields = view.fields?.map((field) => ({
    ...field,
    value: values[field.id] ?? '',
    change(value: string) {
      if (!isCurrent() || session.busy) return;
      values[field.id] = value;
      render();
    },
  }));
  const picker = fields?.find((field) => field.accountPicker);
  // Filter only the Frame addresses supplied by this unlocked session.
  const choices = picker
    ? findLocalEvmRecipientChoices(
        (view.choices ?? []).map(({ label, detail }) => ({
          label,
          address: detail,
        })),
        picker.value.trim()
      ).map(({ label, address }) => ({
        label,
        detail: address,
        selected: picker.value.trim().toLowerCase() === address.toLowerCase(),
        run: () => picker.change(address),
      }))
    : view.choices?.map((choice, index) => ({
        ...choice,
        run: () => run('choice', index),
      }));
  return {
    ...view,
    busy: session.busy,
    back: view.back ? () => run('back') : undefined,
    fields,
    choices,
    actions: [
      ...view.actions.map((action, index) => ({
        ...action,
        run: () => {
          if (!action.disabled) run('action', index);
        },
      })),
      { label: t('guardianControls.exit'), style: 'link', run: exit },
    ],
    display: display && {
      ...display,
      previous: t('guardianControls.previous'),
      next: t('buttons.next'),
      isCurrent,
    },
    scan: scan && {
      copy: {
        title: scan.title,
        instructions: scan.instructions,
        camera: t('secretQr.scan'),
        images: t('guardianControls.images'),
        cancel: t('buttons.cancel'),
        invalid: t('secretQr.scanInvalid'),
        reset: t('guardianControls.reset'),
      },
      liveOnly: scan.liveOnly,
      handoff: scan.liveOnly
        ? undefined
        : { scope: scan.scope, resume: t('guardianControls.resume') },
      createReader,
      isCurrent,
      onClose: () => (view.back ? run('back') : exit()),
      onReview: replace,
    },
  };
}
