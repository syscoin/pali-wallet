/** @jest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { ZeroHash } from 'ethers';
import React from 'react';

import { GuardianPanel } from '../pages/Settings/GuardianPanel';
import { useGuardianQrInput } from '../shared/useGuardianQr';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { createGuardianFlow } from './guardianFlow.mjs';
import {
  createGuardianQrReader,
  encodeGuardianQr,
  guardianPartsReader,
  guardianQrParts,
} from './guardianQr.mjs';
import { pairGuardianRecovery } from './guardianRecovery.mjs';
import {
  encodeGuardianRescue,
  prepareGuardianRescue,
} from './guardianRescue.mjs';
import { useGuardianPanel } from './useGuardianPanel';

const mockGuardianSession = jest.fn();
jest.mock('./guardianSession.mjs', () => ({
  guardianSession: () => mockGuardianSession(),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('components/Icon/Icon', () => ({
  Icon: () => null,
  LoadingSvg: () => null,
  RightOutlined: () => null,
}));
jest.mock('components/SecretQrImport', () => ({
  SecretQrCamera: ({
    frames,
  }: {
    frames: { instructions: string; onFrame(text: string): void };
  }) => (
    <button onClick={() => frames.onFrame('part')}>
      Capture {frames.instructions}
    </button>
  ),
}));
jest.mock('qrcode.react', () => ({
  QRCodeCanvas: ({ value }: { value: string }) => <span>{value}</span>,
}));

const home = { rev: 1, title: 'Choose', actions: [] };
const scan = {
  ...home,
  back: true,
  scan: { title: 'Scan', instructions: 'Scan all', scope: 'account A' },
};
const review = {
  rev: 2,
  title: 'Review payment',
  back: true,
  actions: [{ label: 'Approve' }],
};
const connect = (initial: unknown) => ({
  initial,
  send: jest.fn(),
  close: jest.fn(),
});
function Panel({
  connection,
  exit,
}: {
  connection: ReturnType<typeof connect>;
  exit: () => void;
}) {
  const view = useGuardianPanel(connection, exit);
  return <GuardianPanel view={view} />;
}

test('sends local strings on the selected choice and action only, and goes back without fields', async () => {
  const initial = {
    ...home,
    fields: [
      { id: 'amount', label: 'Amount', value: '1' },
      { id: 'fee', label: 'Fee', value: '0.5' },
    ],
    choices: [{ label: 'First' }, { label: 'Second' }],
  };
  const c = connect(initial),
    exit = jest.fn();
  let finish!: (reply: unknown) => void;
  c.send
    .mockResolvedValueOnce({
      ...review,
      fields: [{ id: 'secret', label: 'Password', secret: true, value: '' }],
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(home);
  render(<Panel connection={c} exit={exit} />);
  const amount = '1.000000000000000001';
  fireEvent.change(screen.getByLabelText('Amount'), {
    target: { value: amount },
  });
  expect(c.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Second'));
  const password = (await screen.findByLabelText(
    'Password'
  )) as HTMLInputElement;
  expect(c.send).toHaveBeenCalledWith({
    rev: 1,
    op: 'choice',
    index: 1,
    values: { amount, fee: '0.5' },
  });
  expect(initial.fields[0].value).toBe('1');
  fireEvent.change(password, { target: { value: 'synthetic' } });
  await act(async () => {
    fireEvent.click(screen.getByText('Approve'));
  });
  expect(c.send).toHaveBeenLastCalledWith({
    rev: 2,
    op: 'action',
    index: 0,
    values: { secret: 'synthetic' },
  });
  expect(password.value).toBe('');
  expect(password.disabled).toBe(true);
  await act(async () => finish({ ...review, rev: 3 }));
  await act(async () => {
    fireEvent.click(screen.getByLabelText('buttons.back'));
  });
  expect(c.send).toHaveBeenLastCalledWith({ rev: 3, op: 'back' });
  fireEvent.click(screen.getByLabelText('guardianControls.exit'));
  expect(exit).toHaveBeenCalledTimes(1);
  expect(c.send).toHaveBeenCalledTimes(3);
});

test('filters Frame accounts and fills the address without sending or changing other fields', async () => {
  const one = '0x' + '12'.repeat(20);
  const two = '0x' + '34'.repeat(20);
  const external = '0x' + '56'.repeat(20);
  const c = connect({
    ...home,
    fields: [
      { id: 'address', label: 'Approval account', accountPicker: true },
      { id: 'fee', label: 'Fee', value: '0.01' },
    ],
    choices: [
      { label: 'Main', detail: one },
      { label: 'Savings', detail: two },
    ],
    actions: [{ label: 'Continue' }],
  });
  c.send.mockResolvedValue(review);
  render(<Panel connection={c} exit={jest.fn()} />);
  const input = screen.getByLabelText('Approval account') as HTMLInputElement;
  fireEvent.change(input, { target: { value: ' SaVin' } });
  expect(screen.queryByText('Main')).toBeNull();
  fireEvent.click(screen.getByText('Savings'));
  expect(input.value).toBe(two);
  expect(
    screen.getByRole('button', { name: /Savings/ }).getAttribute('aria-pressed')
  ).toBe('true');
  expect(c.send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: external } });
  expect(screen.queryByText('Savings')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByText('Continue'));
  });
  expect(c.send.mock.calls).toEqual([
    [
      {
        op: 'action',
        index: 0,
        rev: 1,
        values: { address: external, fee: '0.01' },
      },
    ],
  ]);
});

test('a retired account suggestion cannot fill the next form', () => {
  const picker = {
    ...home,
    fields: [{ id: 'address', label: 'Address', accountPicker: true }],
    choices: [{ label: 'Savings', detail: '0x' + '12'.repeat(20) }],
  };
  const h = renderHook((c) => useGuardianPanel(c, jest.fn()), {
    initialProps: connect(picker),
  });
  const stale = h.result.current.choices![0];
  h.rerender(connect(picker));
  act(() => stale.run());
  expect(h.result.current.fields![0].value).toBe('');
});

test('prevents duplicate actions, and retired callbacks and replies cannot affect another connection', async () => {
  let finish!: (reply: unknown) => void;
  const first = connect({
    ...review,
    actions: [{ disabled: true }, { label: 'Confirm' }],
  });
  first.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const exit = jest.fn();
  const h = renderHook((c) => useGuardianPanel(c, exit), {
    initialProps: first,
  });
  const stale = h.result.current;
  await act(async () => {
    stale.actions[0].run();
    stale.actions[1].run();
    stale.actions[1].run();
    stale.back?.();
  });
  expect(first.send.mock.calls).toEqual([
    [{ rev: 2, op: 'action', index: 1, values: {} }],
  ]);
  h.rerender(connect(home));
  await act(async () => {
    finish(review);
    stale.actions[1].run();
    stale.exit!();
  });
  expect(first.send).toHaveBeenCalledTimes(1);
  expect(h.result.current.title).toBe(home.title);
  expect(exit).not.toHaveBeenCalled();
});

test('serializes distinct QR parts, resets each reader and requires explicit review after scanning', async () => {
  const c = connect(scan),
    exit = jest.fn();
  let finish!: (reply: unknown) => void;
  c.send
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce({ received: 1, total: 2 })
    .mockResolvedValueOnce(review);
  const { result } = renderHook(() => useGuardianPanel(c, exit));
  const qr = result.current.scan!;
  expect(qr.handoff?.scope).toBe('account A');
  const old = qr.createReader(qr.onReview);
  const pending = old.push('first');
  await Promise.resolve();
  old.close();
  const live = qr.createReader(qr.onReview);
  const parts = [live.push('first'), live.push('first'), live.push('second')];
  expect(c.send).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish({ received: 1, total: 2 });
    await pending;
    expect(await parts[0]).toEqual({ received: 1, total: 2 });
    await Promise.all(parts);
  });
  expect(c.send.mock.calls.map(([cmd]) => cmd)).toEqual([
    { rev: 1, op: 'scan', part: 'first', reset: true },
    { rev: 1, op: 'scan', part: 'first', reset: true },
    { rev: 1, op: 'scan', part: 'second' },
  ]);
  expect(result.current.title).toBe('Review payment');
  expect(qr.isCurrent()).toBe(false);
  await live.push('late');
  expect(c.send).toHaveBeenCalledTimes(3);
  expect(exit).not.toHaveBeenCalled();
});

test('a live confirmation can only be scanned in the current wallet session', () => {
  const c = connect({ ...scan, scan: { ...scan.scan, liveOnly: true } });
  const { result } = renderHook(() => useGuardianPanel(c, jest.fn()));
  expect(result.current.scan?.liveOnly).toBe(true);
  expect(result.current.scan?.handoff).toBeUndefined();
});

test('a picker lock preserves public requests and drops live confirmations', async () => {
  const exit = jest.fn();
  const open = (c: ReturnType<typeof connect>) =>
    renderHook(() => useGuardianQrInput(useGuardianPanel(c, exit).scan!));
  const resumable = ['enroll', 'handoff', 'receive'];
  for (const kind of [...resumable, 'confirm', 'accept', 'received']) {
    const old = connect(scan);
    const picker = open(old);
    const part = 'PG1:' + kind + ':' + 'a'.repeat(64) + ':1/1:YQ==';
    await act(async () => {
      await picker.result.current.images(async (accept) => {
        picker.unmount();
        await accept(part);
      });
    });
    expect(old.send).not.toHaveBeenCalled();
    const next = connect(scan);
    const { result, unmount } = open(next);
    expect(next.send).not.toHaveBeenCalled();
    expect(!!result.current.resume).toBe(resumable.includes(kind));
    act(() => result.current.reset());
    unmount();
  }
});

test.each(['start over', 'back', 'retry invalid code'])(
  'a final invitation in flight honors %s without losing the controller revision',
  async (intent) => {
    const hex = (byte: string, n = 32) => '0x' + byte.repeat(n);
    const genesis = hex('ab');
    const device = { chainId: BigInt(5757), genesis };
    const context = { client: { genesis }, current: () => true };
    const invitation = async (address: string) => {
      const owner = {
        ...device,
        role: 'owner',
        address,
        initCodeHash: hex('34'),
      };
      const current = {
        publicKey: hex('56', 48),
        salt: hex('78'),
        nextSignatureBytes: 548,
      };
      const next = { publicKey: hex('9a', 48), salt: hex('bc') };
      const pair = { current, next, rotation: BigInt(0) };
      const [frame] = await encodeGuardianQr(
        { ...context, device: owner },
        'pair',
        pair
      );
      return frame;
    };
    const part =
      intent === 'retry invalid code' ? 'bad' : await invitation(hex('12', 20));
    const owner = hex('45', 20);
    const next = await invitation(owner);
    const save = jest.fn();
    const approver = { ...context, device: { ...device, role: 'approver' } };
    mockGuardianSession.mockResolvedValueOnce({
      genesis,
      read: jest.fn(),
      save,
      receiving: { close: jest.fn() },
      open: () => ({
        state: {
          balance: BigInt(0),
          guardian: { readyAt: BigInt(0), approvalCommitment: hex('00') },
        },
        resumeGrant: jest.fn(),
      }),
      scanInvitation: (done: () => void) =>
        createGuardianQrReader(approver, 'pair', done),
    });
    const flow = await createGuardianFlow(
      {
        accounts: { describe: () => ({ label: 'Local' }) },
        primary: { address: hex('de', 20) },
        check: jest.fn(),
        close: jest.fn(),
        vault: jest.fn(),
      },
      {},
      { genesis }
    );
    const click = (label: string) => {
      const { rev, actions } = flow.view();
      return flow.act({
        rev,
        op: 'action',
        index: actions.findIndex((a: { label: string }) => a.label === label),
      });
    };
    await click('Approve for another account');
    const initial = await click('Scan owner invitation');
    const ready = Promise.withResolvers<void>();
    const delay = Promise.withResolvers<void>();
    const exit = jest.fn();
    const connection = {
      initial,
      close: flow.close,
      async send(command: Record<string, unknown>) {
        const reply = await flow.act(command);
        if (command.op === 'scan') {
          ready.resolve();
          await delay.promise;
        }
        return reply;
      },
    };
    const { result } = renderHook(() => useGuardianPanel(connection, exit));
    const qr = result.current.scan!;
    const input = renderHook(() => useGuardianQrInput(qr)).result;
    const scanImage = (frame: string) =>
      input.current.images(async (accept) => {
        await accept(frame);
      });
    await act(async () => {
      const pending = scanImage(part);
      await ready.promise;
      expect(flow.view().rev).toBeGreaterThan(initial.rev);
      if (intent === 'back') input.current.cancel();
      else input.current.reset();
      const rescan = intent === 'back' ? undefined : scanImage(next);
      delay.resolve();
      await pending;
      await rescan;
    });
    expect(exit).not.toHaveBeenCalled();
    expect(result.current.title).toBe(
      intent === 'back' ? 'Approval device' : 'Check owner account'
    );
    expect(result.current.title).toBe(flow.view().title);
    if (intent !== 'back') expect(result.current.rows?.[0].value).toBe(owner);
    else
      await expect(
        flow.act({ rev: flow.view().rev, op: 'rescan' })
      ).rejects.toThrow('Guardian review changed.');
    await expect(flow.act({ rev: initial.rev, op: 'rescan' })).rejects.toThrow(
      'Guardian review changed.'
    );
    expect(save).not.toHaveBeenCalled();
    flow.close();
  }
);

test('the real panel scans to a display, pages locally and exits on a failed command', async () => {
  const c = connect(scan),
    exit = jest.fn();
  c.send
    .mockResolvedValueOnce({
      ...review,
      display: { label: 'Send', frames: ['PG1:1', 'PG1:2'] },
    })
    .mockRejectedValueOnce(Error('private'));
  render(<Panel connection={c} exit={exit} />);
  fireEvent.click(screen.getByText('secretQr.scan'));
  fireEvent.click(screen.getByText('Capture Scan all'));
  await screen.findByText('PG1:1');
  fireEvent.click(screen.getByText('buttons.next'));
  expect(screen.getByText('PG1:2')).toBeDefined();
  fireEvent.click(screen.getByText('guardianControls.previous'));
  expect(screen.getByText('PG1:1')).toBeDefined();
  expect(c.send).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(screen.getByText('Approve'));
  });
  expect(exit).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('private')).toBeNull();
});

// Exercise the real receiving screens, multipart reader and panel. Keep the
// device's live challenge at the session boundary, just like its signing keys.
test.each(['review', 'reset', 'reset then back', 'back'])(
  'a recovery confirmation in flight honors %s and retires its invitation',
  async (intent) => {
    const hex = (byte: string, n = 32) => '0x' + byte.repeat(n);
    const genesis = hex('ab'),
      salt = hex('71'),
      epoch = BigInt(3);
    const primary = { address: hex('11', 20) };
    const key = (id: string) => ({ publicKey: hex(id, 48), salt: hex(id) });
    const keys = { guardianOpening: () => key('22') };
    const accounts = { get: () => keys, describe: () => primary };
    const initialOwner = key('44');
    const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
      guardianDeployment,
      ZeroHash,
      initialOwner,
      guardianDeployment.chainId
    );
    const info = { address, initCodeHash, initialOwner, userSalt: ZeroHash };
    const config = {
      account: address,
      guardian: hex('77', 20),
      delay: BigInt(60),
      window: BigInt(3600),
    };
    const { client: base, recovery } = pairGuardianRecovery(
      jest.fn(),
      { ...guardianDeployment, expectedGenesisHash: genesis },
      config
    );
    const state = {
      balance: BigInt(0),
      rotation: BigInt(0),
      recoveryState: { epoch, proposal: ZeroHash },
      guardian: {
        recovery,
        recoveryEpoch: epoch,
        delay: BigInt(0),
        recoveryDelay: config.delay,
        recoveryWindow: config.window,
        approvalCommitment: hex('12'),
        readyAt: BigInt(0),
        approvalRotation: BigInt(0),
      },
    };
    const pair = { inspect: () => ({ state, installed: true, epoch }) };
    const details = await prepareGuardianRescue(pair, keys, {
      guardianOpening: () => key('88'),
    });
    const frames = guardianQrParts('receive', genesis, hex('aa', 1800));
    const reply = guardianQrParts('received', salt, hex('bb', 7100));
    let active = false;
    const check = () => {
      if (!active) throw Error('Retired');
    };
    const save = jest.fn();
    mockGuardianSession.mockResolvedValueOnce({
      genesis,
      primary,
      accounts,
      base,
      save,
      read: jest.fn(),
      open: () => ({ info: primary, state, recovery: pair }),
      choiceFor: (_: unknown, draft: unknown) => draft,
      receiving: {
        close: () => {
          active = false;
        },
        invite() {
          active = true;
          return {
            salt,
            frames,
            reader: (done: () => void) =>
              guardianPartsReader(
                'received',
                { scope: salt, check },
                () => ({ id: 'paired', details }),
                done
              ),
          };
        },
      },
    });
    const flow = await createGuardianFlow(
      {
        primary,
        accounts,
        check: jest.fn(),
        close: jest.fn(),
        vault: jest.fn(),
      },
      {},
      { genesis }
    );
    const click = (label: string) => {
      const { rev, actions } = flow.view();
      return flow.act({
        rev,
        op: 'action',
        index: actions.findIndex((a: { label: string }) => a.label === label),
      });
    };
    await click('Recovery');
    await click('Recover or freeze an account');
    const card = await click('Scan recovery card');
    const [part] = encodeGuardianRescue(base, info, config);
    await flow.act({ rev: card.rev, op: 'scan', part });
    await click('Prepare replacement keys');
    expect((await click('On another device')).display?.frames).toEqual(frames);
    const initial = await click('Scan confirmation');
    const ready = Promise.withResolvers<void>(),
      delay = Promise.withResolvers<void>();
    const exit = jest.fn();
    const restored: string[] = [];
    const connection = {
      initial,
      close: flow.close,
      async send(command: Record<string, unknown>) {
        const page = await flow.act(command);
        if (command.op === 'rescan') restored.push(page.scan.scope);
        if (command.part === reply.at(-1)) {
          ready.resolve();
          await delay.promise;
        }
        return page;
      },
    };
    const { result } = renderHook(() => useGuardianPanel(connection, exit));
    const qr = result.current.scan!;
    expect(qr.liveOnly).toBe(true);
    expect(qr.handoff).toBeUndefined();
    const input = renderHook(() => useGuardianQrInput(qr)).result;
    const scanReply = () => {
      input.current.scan();
      for (const chunk of reply) input.current.onFrame(chunk);
    };
    await act(async () => {
      scanReply();
      await ready.promise;
      expect(flow.view().title).toBe('Review recovery');
      if (intent === 'back') input.current.cancel();
      if (intent.startsWith('reset')) input.current.reset();
      if (intent === 'reset') scanReply();
      delay.resolve();
    });
    expect(exit).not.toHaveBeenCalled();
    expect(restored).toEqual(intent === 'review' ? [] : [initial.scan.scope]);
    expect(active).toBe(true);
    if (intent === 'reset then back') {
      expect(flow.view().scan?.scope).toBe(initial.scan.scope);
      expect(result.current.title).toBe('Scan confirmation');
      await act(async () => result.current.back!());
    }
    if (intent === 'back' || intent === 'reset then back') {
      expect(result.current.title).toBe('Pair device');
      expect(result.current.scan).toBeUndefined();
      expect(result.current.display?.frames).toEqual(frames);
      expect(active).toBe(true);
    } else {
      expect(result.current.title).toBe('Review recovery');
      expect(result.current.rows).toContainEqual(
        expect.objectContaining({ value: 'Other device · confirmed' })
      );
      await act(async () => result.current.back!());
      expect(active).toBe(false);
    }
    flow.close();
    expect(active).toBe(false);
    expect(() => flow.view()).toThrow('Unlock Guardian again.');
    expect(save).not.toHaveBeenCalled();
  }
);
