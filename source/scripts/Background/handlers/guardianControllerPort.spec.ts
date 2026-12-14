import { GUARDIAN_PORT, openGuardianPort } from '../../../shared/guardianPort';
import { guardianWallets } from '../controllers/guardianWallet';

import { installGuardianControllerPorts } from './guardianControllerPort';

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
