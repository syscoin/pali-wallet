import { TypedDataEncoder, Wallet, hexlify, toUtf8Bytes } from 'ethers';

import { EVM_NETWORK_DEFINITIONS } from '../../../../shared/evmNetworks';
import { receiverFields } from '../../../../shared/frameWeb3';
import { guardianNetworkConfig } from '../../../../shared/guardianNetworkConfig';
import { guardianWallets } from '../guardianWallet';
import { APPROVAL_CLIENT_READY, APPROVAL_REGISTER } from 'utils/approvalClient';
import { hasExternalWalletPage } from 'utils/extensionContexts';

import { onMessage } from './index';
import { EthMethodHandler } from './method-handlers';
import { getMethodConfig } from './method-registry';

const mockState = jest.fn(),
  mockController = jest.fn(),
  mockPrepare = jest.fn();
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockState(),
    subscribe: () => jest.fn(),
    dispatch: jest.fn(),
  },
}));
jest.mock('scripts/Background', () => ({
  getController: () => mockController(),
}));
jest.mock('scripts/Provider/EthProvider', () => ({ EthProvider: jest.fn() }));
jest.mock('scripts/Provider/SysProvider', () => ({ SysProvider: jest.fn() }));
jest.mock('../nevmFrame', () => ({
  prepareSite: (...args) => mockPrepare(...args),
  prepareMessage: (...args) => mockPrepare(...args),
}));
jest.mock('utils/extensionContexts', () => ({
  hasExternalWalletPage: jest.fn(async () => false),
}));
jest.mock('utils/security/blacklistService', () => ({
  blacklistService: { checkAddress: async () => ({ isBlacklisted: false }) },
}));
jest.mock('../../../../shared/nevmFrameNetwork', () => ({
  ...jest.requireActual('../../../../shared/nevmFrameNetwork'),
  hasNevmFrameNetwork: true,
  nevmFrameNetwork: () => ({}),
  nevmWalletNetwork: ({ chainId }) => ({
    pins: { chainId, genesisHash: '0x' + '34'.repeat(32) },
  }),
}));

jest.mock('../../../../shared/guardianNetworkConfig', () => ({
  guardianNetworkConfig: jest.fn(() => ({
    genesis: '0x' + '33'.repeat(32),
    url: 'https://rpc-zk.syscoin.org',
  })),
}));
const host = 'https://bridge.invalid';
const sendMethod = 'eth_sendTransaction';
const hash = '0x' + '91'.repeat(32);
const site = {
  tab: { id: 5 },
  documentId: 'site-1',
  frameId: 0,
  url: host + '/start',
  origin: host,
};
const params = [
  { from: '0x' + 'ba'.repeat(20), to: '0x' + 'cc'.repeat(20), data: '0xcafe' },
];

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
    vaultGlobal: { activeSlip44: 60, networkStatus: 'idle' },
    spamFilter: { dapps: {} },
    dapp: { dapps: { [host]: grant } },
  };
  const getSeed = jest.fn(async () => 'fixture');
  const wallet = {
    getWalletSessionGeneration: jest.fn(() => 2),
    isUnlocked: () => true,
    ethereumTransaction: {},
  };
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
      isConnected: () => true,
      getAccount: () => ({ ...account, address: '0x' + 'ba'.repeat(20) }),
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
    onRemoved: { addListener: jest.fn(), removeListener: jest.fn() },
    onUpdated: { addListener: jest.fn(), removeListener: jest.fn() },
  };
  (self as any).addEventListener = (_type, listener) => {
    worker = listener;
  };
  (self as any).removeEventListener = jest.fn();
  const open = (sender = site) =>
    new EthMethodHandler().handle({
      originalRequest: {
        host,
        method,
        params: siteParams,
        sender,
        type: 'METHOD_REQUEST',
      },
      methodConfig: getMethodConfig(method)!,
    } as any);
  const dispatch = () =>
    onMessage(
      { type: 'METHOD_REQUEST', data: { method, params: siteParams } },
      site as chrome.runtime.MessageSender
    );
  const begin = async (request = open) => {
    const pending = request();
    await new Promise(setImmediate);
    if (!createPopup.mock.calls.length)
      throw Error(
        'Request stopped before Frame review: ' + JSON.stringify(await pending)
      );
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
    dispatch,
    grant,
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
  expect(JSON.stringify(f.createPopup.mock.calls)).not.toContain('0xcafe');
  const unlock = { kind: 'unlock', password: 'synthetic' };
  expect(await send(unlock, 'different-client')).toBeUndefined();
  expect(f.getSeed).not.toHaveBeenCalled();
  expect(await send(unlock)).toEqual({ view: { title: 'Frame review' } });
  expect(mockPrepare).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ origin: host }),
    expect.objectContaining({ params, sender: params[0].from })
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

const projected = params[0].from;
const genesis = '0x' + '33'.repeat(32);
const siwe = (chainId = 5757) => [
  hexlify(
    toUtf8Bytes(
      [
        'bridge.invalid wants you to sign in with your Ethereum account:',
        projected,
        '',
        'Sync history.',
        '',
        'URI: ' + host,
        'Version: 1',
        'Chain ID: ' + chainId,
        'Nonce: abc123Xy',
        'Issued At: ' + new Date(Date.now() - 5000).toISOString(),
        'Expiration Time: ' + new Date(Date.now() + 240000).toISOString(),
      ].join('\n')
    )
  ),
  projected,
];
const receiver = (destinationGenesis = genesis) => [
  projected,
  JSON.stringify(
    TypedDataEncoder.getPayload(
      { name: 'zkSYS Bridge', version: '1', chainId: 5757 },
      { BridgeRecipient: receiverFields },
      {
        origin: host,
        sourceChainId: 1,
        sourceAccount: params[0].to,
        destinationChainId: 5757,
        destinationGenesis,
        recipient: projected,
        challenge: '0x' + '12'.repeat(32),
        expiresAt: Math.floor(Date.now() / 1000) + 240,
      }
    )
  ),
];

function injected(method: string, request: unknown[], chainId = 5757) {
  const f = setup(method, request);
  const network = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === chainId
  )!.network;
  Object.assign(f.state.vault.activeNetwork, network);
  return f;
}

it.each([
  ['personal_sign', 5757],
  ['eth_signTypedData_v4', 5757],
  [sendMethod, 5757],
  ['personal_sign', 57],
  ['personal_sign', 5700],
] as const)(
  'dispatches injected %s through the registered %i Frame review',
  async (method, chainId) => {
    const request =
      method === sendMethod
        ? params
        : method === 'personal_sign'
        ? siwe(chainId)
        : receiver();
    const f = injected(method, request, chainId);
    const result = method === sendMethod ? hash : '0x' + '13'.repeat(5857);
    f.confirm.mockResolvedValueOnce(result);
    const { pending, send } = await f.begin(f.dispatch);
    expect(await send({ kind: 'unlock', password: 'synthetic' })).toEqual({
      view: { title: 'Frame review' },
    });
    if (method === sendMethod)
      expect(mockPrepare).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          origin: host,
          network: expect.objectContaining({ chainId }),
        }),
        expect.objectContaining({ sender: projected })
      );
    else
      expect(mockPrepare).toHaveBeenCalledWith(
        expect.objectContaining({
          method,
          origin: host,
          params: request,
          sender: projected,
          network: expect.objectContaining({ chainId }),
        })
      );
    expect(f.confirm).not.toHaveBeenCalled();
    expect(await send({ kind: 'approve' })).toEqual({ approved: true });
    expect(await pending).toBe(result);
    expect(f.confirm).toHaveBeenCalledTimes(1);
  }
);

async function expectDenied(f: ReturnType<typeof setup>, code: number) {
  await expect(f.dispatch()).resolves.toMatchObject({ error: { code } });
  expect(f.createPopup).not.toHaveBeenCalled();
  expect(mockPrepare).not.toHaveBeenCalled();
}

it.each([
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_sendRawTransaction',
])('keeps %s disabled on registered 5757', async (method) => {
  await expectDenied(
    injected(
      method,
      method === 'eth_sendRawTransaction' ? ['0x01'] : receiver()
    ),
    4200
  );
});

it('refuses general messages, arbitrary typed data and mismatched Frame requests before opening a popup', async () => {
  await expectDenied(injected('personal_sign', ['0x6869', projected]), -32602);
  await expectDenied(injected('personal_sign', siwe(57)), -32602);
  await expectDenied(
    injected(sendMethod, [{ ...params[0], chainId: '0x39' }]),
    -32602
  );
  await expectDenied(
    injected('personal_sign', [siwe()[0], params[0].to]),
    -32602
  );
  await expectDenied(
    injected('eth_signTypedData_v4', receiver('0x' + '99'.repeat(32))),
    -32602
  );
  const other = TypedDataEncoder.getPayload(
    { name: 'Other', version: '1', chainId: 5757 },
    { Note: [{ name: 'note', type: 'string' }] },
    { note: 'anything' }
  );
  await expectDenied(
    injected('eth_signTypedData_v4', [projected, JSON.stringify(other)]),
    -32602
  );
});

it('requires the granted HD account on 5757', async () => {
  const f = injected('personal_sign', siwe());
  f.grant.accountId++;
  await expectDenied(f, 4100);
});

it('requires a registered 5757 deployment and its canonical network', async () => {
  const f = injected('personal_sign', siwe());
  jest.mocked(guardianNetworkConfig).mockReturnValueOnce(undefined);
  await expectDenied(f, 4200);
  f.state.vault.activeNetwork.url = 'https://other.invalid';
  await expectDenied(f, 4200);
  await expectDenied(injected('personal_sign', siwe(57057), 57057), 4200);
});

it('does not change a queued message into an ordinary Ethereum signature', async () => {
  const f = injected('personal_sign', siwe());
  jest.mocked(hasExternalWalletPage).mockImplementationOnce(async () => {
    Object.assign(f.state.vault.activeNetwork, {
      chainId: 1,
      url: 'https://ethereum-rpc.publicnode.com',
    });
    return false;
  });
  await expectDenied(f, 4100);
});
