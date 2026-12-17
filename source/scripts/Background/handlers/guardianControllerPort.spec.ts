import { GUARDIAN_PORT, openGuardianPort } from '../../../shared/guardianPort';
import * as profiles from '../../../shared/nevmFrameNetwork';
import { guardianWallets } from '../controllers/guardianWallet';
import { walletPersistenceMutex } from 'utils/asyncMutex';

import { installGuardianControllerPorts } from './guardianControllerPort';

const mockReview = jest.fn();
const mockHistory = jest.fn();
jest.mock('../../../wallet/nevmFrameService', () => ({
  readNevmWalletHistory: (options: unknown) => mockHistory(options),
  openNevmWalletReview: (options: unknown) => mockReview(options),
}));
jest.mock('../../../wallet/regtestShrincsPayment', () => ({
  runShrincsPaymentJob: jest.fn(),
}));
jest.mock('../controllers/guardianHd', () => ({
  openGuardianFlow: (...args: unknown[]) => mockFlow(...args),
}));
jest.mock('state/store', () => ({
  getState: () => mockState,
  subscribe: (fn: () => void) => {
    mockNotify = fn;
    return () => undefined;
  },
}));

const mockFlow = jest.fn();
let mockState: any;
let mockNotify: () => void;
const id = 'a'.repeat(32);
const url = 'chrome-extension://' + id + '/app.html';
const command = { kind: 'unlock', password: 'simulated' };

function event() {
  const handlers = new Set<(...params: any[]) => unknown>();
  return {
    addListener: (fn: any) => handlers.add(fn),
    removeListener: (fn: any) => handlers.delete(fn),
    emit: (...params: any[]) =>
      Promise.all([...handlers].map((fn) => fn(...params))),
  };
}

function fixture(sender: Partial<chrome.runtime.MessageSender> = {}) {
  jest.clearAllMocks();
  mockState = { vault: { activeAccount: {}, activeNetwork: {} } };
  const wallet = {};
  const host = { capture: jest.fn(), getSeed: jest.fn(), retire: undefined };
  guardianWallets.set(wallet, host);
  const runtime = {
    id,
    onConnect: event(),
    getURL: (path: string) => 'chrome-extension://' + id + '/' + path,
    getContexts: jest.fn(async () => [
      { documentUrl: url, frameId: 0, contextType: 'POPUP' },
    ]),
  };
  const port = {
    name: GUARDIAN_PORT,
    sender: {
      id,
      url: url + '#/guardian',
      frameId: 0,
      documentId: 'a',
      ...sender,
    },
    onMessage: event(),
    onDisconnect: event(),
    disconnect: jest.fn(),
    postMessage: jest.fn(),
  };
  const flow = {
    close: jest.fn(),
    view: jest.fn(() => ({ preview: true })),
    act: jest.fn(async () => ({ seen: true })),
  };
  mockFlow.mockResolvedValue(flow);
  const dispose = installGuardianControllerPorts(wallet, runtime as any);
  void runtime.onConnect.emit(port);
  return {
    host,
    flow,
    runtime,
    port,
    dispose,
    retire: () => guardianWallets.get(wallet)?.retire?.(),
    send: (seq: number, value: unknown = command) =>
      port.onMessage.emit({ id: seq, command: value }),
  };
}

it.each([
  { url: 'https://site.invalid/app.html' },
  { url: url + '?externalRoute=sign' },
  { url: url.replace('app.html', 'external.html') },
  { id: 'other' },
  { frameId: 1 },
  { documentId: '' },
])('rejects an untrusted sender %j', async (sender) => {
  const f = fixture(sender);
  await f.send(1);
  expect(f.port.disconnect).toHaveBeenCalled();
  expect(mockFlow).not.toHaveBeenCalled();
});

it.each([
  { ...command, rpc: 'http://127.0.0.1' },
  { ...command, index: 7 },
  { kind: 'authorize' },
])('does not delegate unlock selection to the page', async (value) => {
  const f = fixture();
  await f.send(1, value);
  expect(mockFlow).not.toHaveBeenCalled();
  expect(f.port.disconnect).toHaveBeenCalled();
});

it('authenticates a verified toolbar popup, delegates only a separate action and closes on lock', async () => {
  const f = fixture({ tab: undefined, frameId: undefined });
  await f.send(1);
  expect(f.runtime.getContexts).toHaveBeenCalledTimes(1);
  expect(mockFlow).toHaveBeenCalledWith(
    f.host,
    command.password,
    expect.any(Function)
  );
  expect(f.flow.act).not.toHaveBeenCalled();
  expect(f.port.postMessage).toHaveBeenCalledWith({
    id: 1,
    result: { preview: true },
  });
  await f.send(2, { kind: 'details' });
  expect(f.flow.act).toHaveBeenCalledWith({ kind: 'details' });
  expect(f.port.postMessage).toHaveBeenLastCalledWith({
    id: 2,
    result: { seen: true },
  });
  f.retire();
  await f.send(3, { kind: 'details' });
  expect(f.flow.act).toHaveBeenCalledTimes(1);
  expect(f.flow.close).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.port.postMessage.mock.calls)).not.toContain(
    command.password
  );
  f.dispose();
});

it('rejects an unresolved toolbar identity', async () => {
  const f = fixture({ frameId: undefined });
  f.runtime.getContexts.mockResolvedValueOnce([]);
  await f.send(1);
  expect(mockFlow).not.toHaveBeenCalled();
});

it('disposes late access when the document leaves during flow setup', async () => {
  const f = fixture();
  mockFlow.mockImplementationOnce(async () => {
    await f.port.onDisconnect.emit();
    return f.flow;
  });
  await f.send(1);
  expect(f.flow.close).toHaveBeenCalled();
  expect(f.flow.view).not.toHaveBeenCalled();
  expect(f.port.postMessage).not.toHaveBeenCalled();
});

it('invalidates the view on a selection change and conceals internal failures', async () => {
  const f = fixture();
  await f.send(1);
  mockState.vault.activeAccount = {};
  mockNotify();
  expect(f.flow.close).toHaveBeenCalledTimes(1);
  const g = fixture();
  mockFlow.mockRejectedValueOnce(Error(command.password));
  await g.send(1);
  expect(g.port.postMessage).toHaveBeenCalledWith({
    id: 1,
    error: expect.any(String),
  });
  expect(JSON.stringify(g.port.postMessage.mock.calls)).not.toContain(
    command.password
  );
});

it('never retries a lost approval or signs again on a duplicate id', async () => {
  const f = fixture();
  await f.send(1);
  await f.send(2, { kind: 'authorize' });
  await f.send(2, { kind: 'authorize' });
  expect(f.flow.act).toHaveBeenCalledTimes(1);
  expect(f.flow.close).toHaveBeenCalled();
  const lost = jest.fn();
  const port = { ...f.port, onMessage: event(), onDisconnect: event() };
  chrome.runtime.connect = jest.fn(() => port) as any;
  const ui = openGuardianPort(lost);
  const opening = ui.send(command);
  await port.onMessage.emit({ id: 1, result: { preview: true } });
  await expect(opening).resolves.toEqual({ preview: true });
  const request = ui.send({ kind: 'authorize' });
  await expect(ui.send({ kind: 'authorize' })).rejects.toThrow(/progress/);
  const result = expect(request).rejects.toThrow(/ended/);
  await port.onDisconnect.emit();
  await result;
  expect(lost).toHaveBeenCalledTimes(1);
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
  ui.close();
});

describe('NEVM wallet payment on the authenticated app port', () => {
  const recipient = '0x' + '22'.repeat(20);
  const payment = {
    kind: 'review-frame',
    recipient,
    amount: '0.123456789012345678',
    password: 'fixture',
  };
  const hash = '0x' + '42'.repeat(32);
  const address = '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf';
  function frame(chainId: 57 | 5700 = 57) {
    const f = fixture();
    const key = {
      id: 2,
      address,
      xprv: 'encrypted',
      xpub: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    };
    Object.assign(mockState.vault.activeAccount, { id: 2, type: 'HDAccount' });
    Object.assign(mockState.vault.activeNetwork, {
      chainId,
      slip44: 60,
      kind: 'ethereum',
    });
    mockState.vault.accounts = { HDAccount: { 2: key } };
    mockState.vaultGlobal = { activeSlip44: 60 };
    const keyring = {
      isUnlocked: jest.fn(() => true),
      isSeedValid: jest.fn(() => true),
    };
    f.host.capture.mockReturnValue({ keyring, assertCurrent: jest.fn() });
    f.host.getSeed.mockResolvedValue('fixture phrase');
    const confirm = jest.fn(async () => hash);
    const close = jest.fn();
    mockReview.mockImplementation(async ({ current, checkDocument }) => ({
      view: { title: 'Send SYS' },
      close,
      confirm: async () => {
        current();
        await checkDocument();
        return confirm();
      },
    }));
    const enable = () =>
      jest.spyOn(profiles, 'nevmWalletNetwork').mockReturnValue({
        pins: { chainId, enabled: true, genesisHash: hash },
        url: 'https://fixture.invalid',
      });
    return { ...f, key, keyring, confirm, close, enable };
  }
  afterEach(() => jest.restoreAllMocks());

  const history = { kind: 'frame-history', password: payment.password };
  it('opens a fresh read-only history port using the payment journal, never a signer', async () => {
    const f = frame(5700);
    f.enable();
    const rows = [{ id: hash, status: 'unknown' }];
    mockHistory.mockResolvedValueOnce(rows);
    await f.send(1, history);
    const [owner] = mockHistory.mock.calls[0];
    expect(owner).toMatchObject({
      index: 2,
      address,
      network: mockState.vault.activeNetwork,
    });
    expect(owner).not.toHaveProperty('run');
    expect(owner).not.toHaveProperty('payment');
    expect(owner).not.toHaveProperty('onBroadcast');
    expect(f.host.getSeed).toHaveBeenCalledWith(payment.password);
    expect(f.port.postMessage).toHaveBeenCalledWith({ id: 1, result: rows });
    await f.send(2, payment);
    expect(f.port.disconnect).toHaveBeenCalled();
    expect(mockReview).not.toHaveBeenCalled();
    expect(mockFlow).not.toHaveBeenCalled();

    const g = frame(5700);
    await g.send(1, payment);
    expect(mockReview.mock.calls[0][0].journal).toBe(owner.journal);
    expect(owner.journal.crypto).toBe(globalThis.crypto);
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const lock = jest.fn(async (_key, work) => work());
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { locks: { request: lock } },
    });
    const { local } = chrome.storage;
    (local.get as jest.Mock)
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ opaque: 'encrypted' });
    try {
      // Forget uses this mutex to snapshot wallet-owned records before erasure.
      const order: string[] = [];
      let snapshot!: Promise<void>;
      await owner.journal.lock('opaque', async () => {
        expect(await owner.journal.read('opaque')).toBeNull();
        snapshot = walletPersistenceMutex.runExclusive(() => {
          order.push('snapshot');
        });
        await owner.journal.write('opaque', 'encrypted');
        expect(await owner.journal.read('opaque')).toBe('encrypted');
        order.push('write');
      });
      await snapshot;
      expect(order).toEqual(['write', 'snapshot']);
      expect(lock).toHaveBeenCalledWith('opaque', expect.any(Function));
      expect(local.set).toHaveBeenCalledWith({ opaque: 'encrypted' });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });

  it.each([
    'off',
    'locked',
    'selector',
    'wrong password',
    'stale account',
    'stale document',
    'disconnected',
  ])('does not release history on %s', async (reason) => {
    const f = frame();
    if (reason !== 'off') f.enable();
    if (reason === 'locked') f.keyring.isUnlocked.mockReturnValue(false);
    if (reason === 'wrong password')
      f.host.getSeed.mockRejectedValueOnce(Error('secret'));
    mockHistory.mockImplementation(async () => {
      if (reason === 'stale account') f.key.address = recipient;
      if (reason === 'stale document')
        f.runtime.getContexts.mockResolvedValue([]);
      if (reason === 'disconnected') await f.port.onDisconnect.emit();
      return [{ id: hash }];
    });
    await f.send(1, reason === 'selector' ? { ...history, index: 1 } : history);
    if (['off', 'locked', 'selector', 'wrong password'].includes(reason))
      expect(mockHistory).not.toHaveBeenCalled();
    else expect(mockHistory).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.port.postMessage.mock.calls)).not.toContain(hash);
    expect(JSON.stringify(f.port.postMessage.mock.calls)).not.toContain(
      'secret'
    );
    expect(mockReview).not.toHaveBeenCalled();
  });

  it.each([57, 5700] as const)(
    'requires a separate one-shot confirmation for chain %s',
    async (chainId) => {
      const f = frame(chainId);
      f.enable();
      await f.send(1, payment);
      expect(f.host.getSeed).toHaveBeenCalledWith(payment.password);
      expect(mockReview).toHaveBeenCalledWith(
        expect.objectContaining({
          index: 2,
          address,
          network: mockState.vault.activeNetwork,
          payment: { recipient, amount: payment.amount },
        })
      );
      expect(f.confirm).not.toHaveBeenCalled();
      expect(f.port.postMessage).toHaveBeenCalledWith({
        id: 1,
        result: { title: 'Send SYS' },
      });
      await f.send(2, { kind: 'confirm-frame' });
      await f.send(3, { kind: 'confirm-frame' });
      expect(f.port.postMessage).toHaveBeenCalledWith({
        id: 2,
        result: { hash },
      });
      expect(f.confirm).toHaveBeenCalledTimes(1);
      expect(f.close).toHaveBeenCalled();
      expect(mockFlow).not.toHaveBeenCalled();
      expect(JSON.stringify(f.port.postMessage.mock.calls)).not.toContain(
        'fixture'
      );
    }
  );

  it.each([
    'off',
    'ledger',
    'locked',
    'imported',
    'origin',
    'token',
    'max',
    'precision',
    'data',
    'zero',
  ])('refuses %s before accessing the seed', async (reason) => {
    const f = frame();
    if (reason !== 'off') f.enable();
    const raw: Record<string, unknown> = { ...payment };
    if (reason === 'ledger') Object.assign(f.key, { isLedgerWallet: true });
    if (reason === 'locked') f.keyring.isUnlocked.mockReturnValue(false);
    if (reason === 'imported') mockState.vault.activeAccount.type = 'Imported';
    if (reason === 'origin') raw.origin = 'https://example.test';
    if (reason === 'token') raw.token = recipient;
    if (reason === 'max') raw.amount = 'Max';
    if (reason === 'precision') raw.amount = '1.0000000000000000001';
    if (reason === 'data') raw.data = '0x1234';
    if (reason === 'zero') raw.recipient = '0x' + '0'.repeat(40);
    await f.send(1, raw);
    expect(f.host.getSeed).not.toHaveBeenCalled();
    expect(mockReview).not.toHaveBeenCalled();
    expect(f.port.disconnect).toHaveBeenCalled();
  });

  it.each([true, false])(
    'cannot submit a read-only or expired review (infoOnly %s)',
    async (infoOnly) => {
      const f = frame();
      f.enable();
      const confirm = jest
        .fn()
        .mockRejectedValue(Error('expired before broadcast'));
      mockReview.mockImplementationOnce(async () => ({
        view: { title: 'Send SYS', infoOnly },
        close: f.close,
        confirm,
      }));
      await f.send(1, payment);
      await f.send(2, { kind: 'confirm-frame' });
      expect(confirm).toHaveBeenCalledTimes(infoOnly ? 0 : 1);
      if (!infoOnly)
        expect(f.port.postMessage).toHaveBeenCalledWith({
          id: 2,
          result: { unsent: true },
        });
      expect(f.close).toHaveBeenCalled();
    }
  );

  it('keeps the transaction ID on an unanswered submission and refuses a second attempt', async () => {
    const f = frame();
    f.enable();
    const confirm = jest.fn();
    mockReview.mockImplementationOnce(async ({ onBroadcast }) => ({
      view: { title: 'Send SYS' },
      close: f.close,
      confirm: () => {
        confirm();
        onBroadcast(hash);
        throw Error('lost reply');
      },
    }));
    await f.send(1, payment);
    await f.send(2, { kind: 'confirm-frame' });
    expect(f.port.postMessage).toHaveBeenCalledWith({
      id: 2,
      result: { hash, uncertain: true },
    });
    await f.send(3, { kind: 'confirm-frame' });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each(['document', 'locked', 'changed', 'extra'])(
    'does not confirm after %s',
    async (reason) => {
      const f = frame();
      f.enable();
      await f.send(1, payment);
      expect(mockReview).toHaveBeenCalledTimes(1);
      if (reason === 'document') f.runtime.getContexts.mockResolvedValue([]);
      if (reason === 'locked') f.keyring.isUnlocked.mockReturnValue(false);
      if (reason === 'changed') f.key.address = recipient;
      await f.send(2, {
        kind: 'confirm-frame',
        ...(reason === 'extra' ? { amount: '2' } : {}),
      });
      expect(f.confirm).not.toHaveBeenCalled();
      expect(f.close).toHaveBeenCalled();
    }
  );
});
