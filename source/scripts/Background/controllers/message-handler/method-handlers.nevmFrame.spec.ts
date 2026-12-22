import { Wallet } from 'ethers';

import { guardianWallets } from '../guardianWallet';
import { APPROVAL_CLIENT_READY, APPROVAL_REGISTER } from 'utils/approvalClient';

import { EthMethodHandler, WalletMethodHandler } from './method-handlers';
import { getMethodConfig } from './method-registry';

const mockState = jest.fn(),
  mockController = jest.fn(),
  mockPrepare = jest.fn();
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState(), subscribe: () => jest.fn() },
}));
jest.mock('scripts/Background', () => ({
  getController: () => mockController(),
}));
jest.mock('scripts/Provider/EthProvider', () => ({ EthProvider: jest.fn() }));
jest.mock('scripts/Provider/SysProvider', () => ({ SysProvider: jest.fn() }));
jest.mock('../nevmFrame', () => ({
  prepareFrame: (...args) => mockPrepare(...args),
}));
jest.mock('./request-pipeline', () => ({
  requestCoordinator: { coordinatePopupRequest: (_context, open) => open() },
}));
jest.mock('../../../../shared/nevmFrameNetwork', () => ({
  ...jest.requireActual('../../../../shared/nevmFrameNetwork'),
  hasNevmFrameNetwork: true,
  nevmFrameNetwork: () => ({}),
  nevmWalletNetwork: () => ({
    pins: { chainId: 57, genesisHash: '0x' + '34'.repeat(32) },
  }),
}));

jest.mock('../../../../shared/guardianNetworkConfig', () => ({
  guardianNetworkConfig: () => ({
    genesis: '0x' + '33'.repeat(32),
    url: 'https://rpc-zk.syscoin.org',
  }),
}));
const host = 'https://bridge.invalid';
const sendMethod = 'pali_sendFrameTransaction';
const hash = '0x' + '91'.repeat(32);
const site = {
  tab: { id: 5 },
  documentId: 'site-1',
  frameId: 0,
  url: host + '/start',
  origin: host,
};
const params = [{ data: 'reviewed' }];

function setup(method = sendMethod, siteParams: unknown[] = params) {
  (crypto as any).randomUUID = jest
    .fn()
    .mockReturnValueOnce('review-id')
    .mockReturnValue('challenge');
  const hd = new Wallet('0x' + '21'.repeat(32));
  const account = {
    id: 0,
    address: hd.address,
    xpub: hd.signingKey.compressedPublicKey,
    xprv: 'fixture',
  };
  const grant = { chain: 'ethereum', accountId: 0, accountType: 'HDAccount' };
  const state = {
    vault: {
      activeAccount: { id: 0, type: 'HDAccount' },
      accounts: { HDAccount: { 0: account } },
      activeNetwork: {
        kind: 'ethereum',
        chainId: 57,
        url: 'https://rpc.syscoin.org',
        slip44: 60,
      },
    },
    vaultGlobal: { activeSlip44: 60 },
    dapp: { dapps: { [host]: grant } },
  };
  const getSeed = jest.fn(async () => 'fixture');
  const wallet = { getWalletSessionGeneration: jest.fn(() => 2) };
  guardianWallets.set(wallet, {
    getSeed,
    capture: () => ({
      assertCurrent: jest.fn(),
      keyring: { isUnlocked: () => true, isSeedValid: () => true },
    }),
  } as any);
  const createPopup = jest.fn().mockResolvedValue({ id: 11 });
  mockState.mockReturnValue(state);
  mockController.mockReturnValue({
    createPopup,
    wallet,
    dapp: {
      get: () => grant,
      getAccount: () =>
        method === sendMethod
          ? account
          : { ...account, address: '0x' + 'ba'.repeat(20) },
    },
  });
  const close = jest.fn(),
    confirm = jest.fn(async () => hash);
  mockPrepare.mockResolvedValue({
    view: { title: 'Frame review' },
    confirm,
    close,
  });
  let register, worker;
  (chrome.runtime as any).id = 'pali';
  (chrome.runtime as any).getURL = (path: string) =>
    'chrome-extension://pali/' + path;
  (chrome.runtime as any).onMessage = {
    addListener: (listener) => {
      register = listener;
    },
    removeListener: jest.fn(),
  };
  (chrome as any).windows = {
    onRemoved: { addListener: jest.fn(), removeListener: jest.fn() },
    remove: jest.fn(),
  };
  const live = jest.fn(async () => ({ documentActive: true }));
  (chrome as any).tabs = {
    sendMessage: live,
    onUpdated: { addListener: jest.fn(), removeListener: jest.fn() },
  };
  (self as any).addEventListener = (_type, listener) => {
    worker = listener;
  };
  (self as any).removeEventListener = jest.fn();
  const open = (sender = site) =>
    (method === 'personal_sign' || method === 'eth_signTypedData_v4'
      ? new EthMethodHandler()
      : new WalletMethodHandler()
    ).handle({
      originalRequest: {
        host,
        method,
        params: siteParams,
        sender,
        type: 'METHOD_REQUEST',
      },
      methodConfig: getMethodConfig(method)!,
    } as any);
  const begin = async () => {
    const pending = open();
    await new Promise(setImmediate);
    const data = createPopup.mock.calls[0][1];
    const { approvalId } = data;
    const source = {
      id: 'bound-client',
      url:
        'chrome-extension://pali/external.html?data=' +
        encodeURIComponent(JSON.stringify(data)),
    };
    (self as any).clients = { get: async () => source };
    const reply = jest.fn();
    register(
      { type: APPROVAL_REGISTER, approvalId },
      {
        id: 'pali',
        tab: { id: 8, windowId: 11 },
        frameId: 0,
        documentId: 'approver',
        url: source.url,
      },
      reply
    );
    const challenge = reply.mock.calls[0][0].challenge;
    const deliver = (payload, client = source.id) => {
      const port = { postMessage: jest.fn(), close: jest.fn() };
      worker({
        data: { ...payload, approvalId },
        ports: [port],
        source: { ...source, id: client },
      });
      return port.postMessage;
    };
    expect(
      deliver({ eventName: APPROVAL_CLIENT_READY, challenge })
    ).toHaveBeenCalledWith(expect.objectContaining({ status: 'ready' }));
    const send = async (command, client?: string) => {
      const respond = deliver(
        {
          eventName: method + '.' + host,
          command,
          detail: JSON.stringify('arbitrary-popup-result'),
        },
        client
      );
      await new Promise(setImmediate);
      return respond.mock.calls[0]?.[0];
    };
    return { pending, send };
  };
  return {
    begin,
    open,
    live,
    createPopup,
    getSeed,
    state,
    confirm,
    close,
    wallet,
  };
}

beforeEach(() => jest.clearAllMocks());

it('only the registered popup can ask for a view and then submit its worker-held request', async () => {
  const f = setup();
  const { pending, send } = await f.begin();
  expect(JSON.stringify(f.createPopup.mock.calls)).not.toContain('reviewed');
  const unlock = { kind: 'unlock', password: 'synthetic' };
  expect(await send(unlock, 'different-client')).toBeUndefined();
  expect(f.getSeed).not.toHaveBeenCalled();
  expect(await send(unlock)).toEqual({ view: { title: 'Frame review' } });
  expect(mockPrepare).toHaveBeenCalledWith(
    expect.objectContaining({ params, method: sendMethod, origin: host })
  );
  expect(f.confirm).not.toHaveBeenCalled();
  expect(await send({ kind: 'approve' })).toEqual({ approved: true });
  expect(await pending).toBe(hash);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(f.close).toHaveBeenCalled();
});

it.each(['grant', 'network', 'wallet', 'document'])(
  'retires a verified request after a changed %s',
  async (reason) => {
    const f = setup();
    const { pending, send } = await f.begin();
    const failure = expect(pending).rejects.toThrow(
      reason === 'document' ? /Frame review failed/ : /Request cancelled/
    );
    await send({ kind: 'unlock', password: 'synthetic' });
    if (reason === 'grant')
      f.state.dapp.dapps[host] = { ...f.state.dapp.dapps[host] };
    if (reason === 'network') f.state.vault.activeNetwork.chainId = 5700;
    if (reason === 'wallet')
      f.wallet.getWalletSessionGeneration.mockReturnValue(3);
    if (reason === 'document')
      f.live.mockResolvedValue({ documentActive: false });
    await send({ kind: 'approve' });
    await failure;
    expect(f.confirm).not.toHaveBeenCalled();
  }
);

it('refuses an unattested site or an approval without a prior review', async () => {
  const f = setup();
  await expect(
    f.open({ ...site, origin: 'https://different.invalid' })
  ).rejects.toThrow();
  expect(f.createPopup).not.toHaveBeenCalled();
  const { pending, send } = await f.begin();
  const failure = expect(pending).rejects.toThrow(/Frame review failed/);
  await send({ kind: 'approve' });
  await failure;
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.getSeed).not.toHaveBeenCalled();
});

it('keeps the retired wallet-specific message method out of the RPC registry', () => {
  expect(getMethodConfig('pali_signFrameMessage')).toBeUndefined();
});

it.each(['personal_sign', 'eth_signTypedData_v4'])(
  'routes %s only to the popup for the approved Frame address',
  async (method) => {
    const sender = '0x' + 'ba'.repeat(20);
    const request =
      method === 'personal_sign' ? ['0x6869', sender] : [sender, '{}'];
    const f = setup(method, request);
    const result = '0x' + '13'.repeat(5857);
    f.confirm.mockResolvedValueOnce(result as never);
    const { pending, send } = await f.begin();
    expect(await send({ kind: 'unlock', password: 'synthetic' })).toEqual({
      view: { title: 'Frame review' },
    });
    expect(mockPrepare).toHaveBeenCalledWith(
      expect.objectContaining({ method, sender, origin: host, params: request })
    );
    expect(f.confirm).not.toHaveBeenCalled();
    expect(await send({ kind: 'approve' })).toEqual({ approved: true });
    expect(await pending).toBe(result);
    expect(f.close).toHaveBeenCalled();
  }
);
