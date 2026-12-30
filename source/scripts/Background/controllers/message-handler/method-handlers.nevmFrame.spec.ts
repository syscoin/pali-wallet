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
import { MethodRoute } from './types';

const mockState = jest.fn(),
  mockController = jest.fn(),
  mockBlacklist = jest.fn<Promise<{ isBlacklisted: boolean }>, [string]>(
    async () => ({ isBlacklisted: false })
  ),
  mockStatus = jest.fn(),
  mockEligible = jest.fn().mockResolvedValue(true),
  mockLegacy = jest.fn().mockResolvedValue(null),
  mockLegacyStatus = jest.fn(),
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
jest.mock('./sendCallsBundles', () => ({
  getStoredSendCallsBundle: (...args) => mockLegacy(...args),
  resolveCallsStatus: (...args) => mockLegacyStatus(...args),
}));
jest.mock('../nevmFrame', () => ({
  frameBatchEligible: (...args) => mockEligible(...args),
  prepareSite: (...args) => mockPrepare(...args),
  readBatchStatus: (...args) => mockStatus(...args),
  prepareMessage: (...args) => mockPrepare(...args),
}));
jest.mock('utils/extensionContexts', () => ({
  hasExternalWalletPage: jest.fn(async () => false),
}));
jest.mock('utils/security/blacklistService', () => ({
  blacklistService: {
    checkAddress: (address: string) => mockBlacklist(address),
  },
}));
jest.mock('../../../../shared/nevmFrameNetwork', () => ({
  ...jest.requireActual('../../../../shared/nevmFrameNetwork'),
  hasNevmFrameNetwork: true,
  nevmFrameNetwork: () => undefined,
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
    recoverStoppedEoaCalls: jest.fn(),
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
    const getClient = jest.fn(async () => source);
    (self as any).clients = { get: getClient };
    const tab = { id: 8, windowId: 11 };
    const reply = jest.fn();
    register(
      { type: APPROVAL_REGISTER, approvalId },
      {
        id: 'pali',
        tab,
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
    const acknowledgeStatus = () =>
      deliver({ eventName: method + '.' + host, detail: JSON.stringify(null) });
    const interrupt = (kind: 'close' | 'cancel' | 'navigate' | 'reload') => {
      const notify = (event: { addListener: unknown }, ...args: unknown[]) => {
        const listeners = (event.addListener as jest.Mock).mock.calls;
        expect(listeners.length).toBeGreaterThan(0);
        for (const [listener] of listeners) listener(...args);
      };
      if (kind === 'close') notify(chrome.windows.onRemoved, tab.windowId);
      else if (kind === 'cancel') notify(chrome.tabs.onRemoved, site.tab.id);
      else if (kind === 'navigate')
        notify(chrome.tabs.onUpdated, tab.id, {
          url: chrome.runtime.getURL('app.html'),
        });
      else {
        // A reload keeps the URL but loses the enrolled service-worker client.
        getClient.mockResolvedValueOnce(undefined);
        notify(chrome.tabs.onUpdated, tab.id, {
          status: 'loading',
          url: source.url,
        });
      }
    };
    return { pending, send, acknowledgeStatus, interrupt };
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

const batch = (chainId = 5757, version = '2.0.0') => ({
  version,
  chainId: '0x' + chainId.toString(16),
  from: projected,
  id: '0x1234',
  atomicRequired: true,
  calls: [
    { to: params[0].to, value: '0x1' },
    { to: '0x' + 'dd'.repeat(20), data: '0x12345678' },
  ],
});

it.each([57, 5700, 5757])(
  'advertises atomic and sends the ordered calls through one Frame approval on %i',
  async (chainId) => {
    const request = batch(chainId);
    expect(getMethodConfig('wallet_sendCalls')?.popupRoute).toBe(
      MethodRoute.NevmFrame
    );
    const capabilities = injected(
      'wallet_getCapabilities',
      [projected],
      chainId
    );
    await expect(capabilities.dispatch()).resolves.toEqual({
      [request.chainId]: {
        paliFrame: { supported: true, type: '0x6' },
        atomic: { status: 'supported' },
      },
    });
    const f = injected('wallet_sendCalls', [request], chainId);
    f.confirm.mockResolvedValueOnce(request.id);
    const { pending, send } = await f.begin(f.dispatch);
    expect(JSON.stringify(f.createPopup.mock.calls)).not.toContain(
      '0x12345678'
    );
    expect(await send({ kind: 'unlock', password: 'synthetic' })).toEqual({
      view: { title: 'Frame review' },
    });
    expect(mockPrepare).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        origin: host,
        network: expect.objectContaining({ chainId }),
      }),
      expect.objectContaining({
        method: 'wallet_sendCalls',
        sender: projected,
        params: [
          expect.objectContaining({
            id: request.id,
            calls: [
              expect.objectContaining(request.calls[0]),
              expect.objectContaining(request.calls[1]),
            ],
          }),
        ],
      })
    );
    expect(f.confirm).not.toHaveBeenCalled();
    expect(await send({ kind: 'approve' })).toEqual({ approved: true });
    expect(await pending).toEqual({ id: request.id });
    expect(f.confirm).toHaveBeenCalledTimes(1);
    expect(f.createPopup).toHaveBeenCalledTimes(1);
  }
);

describe.each([57, 5700, 5757])(
  'wallet_sendCalls approval on %i',
  (chainId) => {
    it.each(
      (['close', 'cancel', 'navigate', 'reload'] as const).flatMap((kind) =>
        [false, true].map((broadcast) => ({ kind, broadcast }))
      )
    )(
      'handles $kind with broadcast=$broadcast',
      async ({ kind, broadcast }) => {
        const request = batch(chainId);
        const f = injected('wallet_sendCalls', [request], chainId);
        const { pending, send, interrupt } = await f.begin(f.dispatch);
        expect(await send({ kind: 'unlock', password: 'synthetic' })).toEqual({
          view: { title: 'Frame review' },
        });
        const [, { checkDocument, current }, transaction] =
          mockPrepare.mock.calls[0];
        expect(transaction.method).toBe('wallet_sendCalls');
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const post = jest.fn();
        // Hold the signer before its final document check or the RPC after
        // handoff. The real popup owns the onBroadcast callback and error code.
        f.confirm.mockImplementationOnce(async () => {
          if (!broadcast) await held;
          await checkDocument();
          transaction.onBroadcast(hash);
          current();
          post(hash);
          if (broadcast) await held;
          return request.id;
        });
        try {
          expect(await send({ kind: 'approve' })).toBeUndefined();
          expect(f.confirm).toHaveBeenCalledTimes(1);
          expect(post).toHaveBeenCalledTimes(broadcast ? 1 : 0);
          interrupt(kind);
          await expect(pending).resolves.toMatchObject({
            error: broadcast
              ? {
                  code: -32603,
                  message: expect.stringContaining('outcome is unknown'),
                }
              : { code: 4001 },
          });
          expect(f.close).toHaveBeenCalled();
          expect(current).toThrow('no longer current');
        } finally {
          release();
        }
        const confirmation = f.confirm.mock.results[0].value;
        if (broadcast) await expect(confirmation).resolves.toBe(request.id);
        else await expect(confirmation).rejects.toMatchObject({ code: 4001 });
        expect(post).toHaveBeenCalledTimes(broadcast ? 1 : 0);
        expect(f.confirm).toHaveBeenCalledTimes(1);
      }
    );
  }
);

it('returns a string batch ID for version 1.0', async () => {
  const request = batch(5757, '1.0');
  const f = injected('wallet_sendCalls', [request]);
  f.confirm.mockResolvedValueOnce(request.id);
  const { pending, send } = await f.begin(f.dispatch);
  await send({ kind: 'unlock', password: 'synthetic' });
  await send({ kind: 'approve' });
  expect(await pending).toBe(request.id);
});

it('preserves duplicate ID errors without exposing signer errors', async () => {
  const f = injected('wallet_sendCalls', [batch()]);
  mockPrepare.mockRejectedValueOnce({ code: 5720, message: 'private detail' });
  const { pending, send } = await f.begin(f.dispatch);
  await send({ kind: 'unlock', password: 'synthetic' });
  const result = await pending;
  expect(result).toMatchObject({ error: { code: 5720 } });
  expect(JSON.stringify(result)).not.toContain('private detail');
  expect(f.confirm).not.toHaveBeenCalled();
});

it('refuses stale batch grants, mismatched senders and mismatched chains before review', async () => {
  const f = injected('wallet_sendCalls', [batch()]);
  f.grant.accountId++;
  await expectDenied(f, 4100);
  await expectDenied(
    injected('wallet_sendCalls', [{ ...batch(), from: params[0].to }]),
    4100
  );
  await expectDenied(injected('wallet_sendCalls', [batch(57)]), 5710);
  await expectDenied(
    injected('wallet_sendCalls', [
      {
        ...batch(),
        calls: Array(9).fill(batch().calls[0]),
      },
    ]),
    5740
  );
  await expectDenied(
    injected('wallet_sendCalls', [
      {
        ...batch(),
        calls: [{ to: projected }],
      },
    ]),
    -32602
  );
  expect(mockEligible).not.toHaveBeenCalled();
});

it('reads a single transaction status only for the connected sender, chain and origin', async () => {
  const { id } = batch();
  const f = injected('wallet_getCallsStatus', [id]);
  const result = {
    id,
    version: '2.0.0',
    status: 200,
    atomic: true,
    receipts: [{ transactionHash: hash }],
  };
  mockStatus.mockResolvedValueOnce(result);
  await expect(f.dispatch()).resolves.toEqual(result);
  expect(mockStatus).toHaveBeenCalledWith({
    origin: host,
    network: f.state.vault.activeNetwork,
    sender: projected,
    id,
  });
  expect(f.createPopup).not.toHaveBeenCalled();
  expect(mockPrepare).not.toHaveBeenCalled();
});

it('withholds pending status after the wallet session changes during the read', async () => {
  const { id } = batch();
  const f = injected('wallet_getCallsStatus', [id]);
  mockStatus.mockImplementationOnce(async () => {
    f.wallet.getWalletSessionGeneration.mockReturnValue(3);
    return { id, status: 100 };
  });
  await expectDenied(f, 4100);
});

it('retires an authorized batch if the chain changes while the review is queued', async () => {
  const f = injected('wallet_sendCalls', [batch()]);
  jest.mocked(hasExternalWalletPage).mockImplementationOnce(async () => {
    Object.assign(f.state.vault.activeNetwork, {
      chainId: 1,
      url: 'https://ethereum-rpc.publicnode.com',
    });
    return false;
  });
  await expectDenied(f, 4100);
});

it('does not advertise atomic calls for the underlying HD address', async () => {
  const f = injected('wallet_getCapabilities', [projected]);
  const hd = f.state.vault.accounts.HDAccount[0];
  mockController().dapp.getAccount = () => hd;
  await expectDenied(f, 4100);
});

it('binds an omitted sender to the projected account and drops injected approval state', async () => {
  const request = {
    ...batch(),
    from: undefined,
    approvedContext: { account: { address: params[0].to }, chainId: 57 },
  };
  const f = injected('wallet_sendCalls', [request]);
  const { pending, send } = await f.begin(f.dispatch);
  await send({ kind: 'unlock', password: 'synthetic' });
  const transaction = mockPrepare.mock.calls[0][2];
  expect(transaction.sender).toBe(projected);
  expect(transaction.params[0]).not.toHaveProperty('approvedContext');
  f.state.dapp.dapps[host] = { ...f.grant };
  await send({ kind: 'approve' });
  expect(await pending).toMatchObject({ error: { code: 4001 } });
  expect(f.confirm).not.toHaveBeenCalled();
});

it('preserves error 5700 for unsupported required capabilities before review', async () => {
  const capabilities = { paymasterService: { optional: false } };
  await expectDenied(
    injected('wallet_sendCalls', [{ ...batch(), capabilities }]),
    5700
  );
  await expectDenied(
    injected('wallet_sendCalls', [
      {
        ...batch(),
        calls: [{ ...batch().calls[0], capabilities }],
      },
    ]),
    5700
  );
});

it('checks every call and blocks a blacklisted spender in a later approval before review', async () => {
  const spender = '0x' + '77'.repeat(20);
  const request = batch();
  request.calls[1].data =
    '0x095ea7b3' + spender.slice(2).padStart(64, '0') + '1'.padStart(64, '0');
  mockBlacklist
    .mockResolvedValueOnce({ isBlacklisted: false })
    .mockResolvedValueOnce({ isBlacklisted: false })
    .mockImplementationOnce(async () => ({
      isBlacklisted: true,
      severity: 'high',
    }));
  await expectDenied(injected('wallet_sendCalls', [request]), 4100);
  expect(
    mockBlacklist.mock.calls.map(([address]) => address.toLowerCase())
  ).toEqual([request.calls[0].to, request.calls[1].to, spender]);
});

it('checks the token and spender inside Permit2 approvals before batch review', async () => {
  const spender = '0x' + '77'.repeat(20);
  const token = '0x' + '44'.repeat(20);
  const request = batch();
  request.calls[1].data =
    '0x87517c45' +
    token.slice(2).padStart(64, '0') +
    spender.slice(2).padStart(64, '0') +
    '1'.padStart(64, '0') +
    'ffffffff'.padStart(64, '0');
  mockBlacklist
    .mockResolvedValueOnce({ isBlacklisted: false })
    .mockResolvedValueOnce({ isBlacklisted: false })
    .mockResolvedValueOnce({ isBlacklisted: false })
    .mockImplementationOnce(async () => ({
      isBlacklisted: true,
      severity: 'critical',
    }));
  await expectDenied(injected('wallet_sendCalls', [request]), 4100);
  expect(
    mockBlacklist.mock.calls.map(([address]) => address.toLowerCase())
  ).toEqual([request.calls[0].to, request.calls[1].to, token, spender]);
});

it.each([57, 5700, 5757])(
  'returns and shows the verified receipt for %i without starting another submission',
  async (chainId) => {
    const { id, chainId: hex } = batch(chainId);
    const result = {
      id,
      version: '2.0.0',
      chainId: hex,
      status: 500,
      atomic: true,
      receipts: [
        {
          transactionHash: hash,
          status: '0x0',
          blockNumber: '0x2',
          gasUsed: '0x100',
          logs: [],
        },
      ],
    };
    mockStatus.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
    const f = injected('wallet_getCallsStatus', [id], chainId);
    await expect(f.dispatch()).resolves.toEqual(result);
    expect(f.createPopup).not.toHaveBeenCalled();
    const g = injected('wallet_showCallsStatus', [id], chainId);
    const popup = await g.begin(g.dispatch);
    expect(g.createPopup).toHaveBeenCalledWith(
      'tx/calls-status',
      expect.objectContaining({
        host,
        eventName: 'wallet_showCallsStatus',
        frameBatch: true,
        callsStatus: result,
      })
    );
    popup.acknowledgeStatus();
    await expect(popup.pending).resolves.toBeNull();
    expect(mockStatus).toHaveBeenCalledTimes(2);
    expect(mockLegacy).not.toHaveBeenCalled();
    expect(g.wallet.recoverStoppedEoaCalls).not.toHaveBeenCalled();
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(mockEligible).not.toHaveBeenCalled();
  }
);

it.each(['wallet_getCallsStatus', 'wallet_showCallsStatus'])(
  'rejects unknown and malformed IDs for %s without recovery or popup',
  async (method) => {
    const f = injected(method, ['0x1234']);
    mockStatus.mockResolvedValueOnce(undefined);
    await expectDenied(f, 5730);
    expect(f.wallet.recoverStoppedEoaCalls).not.toHaveBeenCalled();
    expect(mockLegacy).toHaveBeenCalledWith(host, '0x1234');
    for (const values of [
      [],
      ['unknown'],
      ['0x'],
      ['0x1', '0x2'],
      ['0x' + 'af'.repeat(4097)],
    ])
      await expectDenied(injected(method, values), -32602);
    expect(mockStatus).toHaveBeenCalledTimes(1);
    expect(mockLegacy).toHaveBeenCalledTimes(1);
  }
);

it.each([57, 5700, 5757])(
  'omits atomic capability and refuses a protected account on %i',
  async (chainId) => {
    const request = batch(chainId);
    mockEligible
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(Error('unavailable'));
    const f = injected(
      'wallet_getCapabilities',
      [projected, [request.chainId]],
      chainId
    );
    await expect(f.dispatch()).resolves.toEqual({
      [request.chainId]: { paliFrame: { supported: true, type: '0x6' } },
    });
    expect(mockEligible).toHaveBeenCalledWith(
      f.state.vault.activeNetwork,
      projected
    );
    await expectDenied(injected('wallet_sendCalls', [request], chainId), 5760);
    await expectDenied(
      injected(
        'wallet_sendCalls',
        [{ ...request, atomicRequired: false }],
        chainId
      ),
      4200
    );
  }
);

it.each(['wallet_getCapabilities', 'wallet_sendCalls'])(
  'fails closed if authority changes during the %s account check',
  async (method) => {
    const f = injected(
      method,
      method === 'wallet_sendCalls' ? [batch()] : [projected]
    );
    mockEligible.mockImplementationOnce(async () => {
      f.wallet.getWalletSessionGeneration.mockReturnValue(4);
      return true;
    });
    await expectDenied(f, 4100);
  }
);

it('never probes a filtered chain or opens a connection from capability discovery', async () => {
  const f = injected('wallet_getCapabilities', [projected, ['0x1']]);
  await expect(f.dispatch()).resolves.toEqual({});
  const g = injected('wallet_getCapabilities', [projected]);
  mockController().dapp.isConnected = () => false;
  await expectDenied(g, 4100);
  expect(mockEligible).not.toHaveBeenCalled();
});

it('keeps a known historical ID available without presenting it as a Frame rotation', async () => {
  const result = {
    version: '2.0.0',
    id: '0xabc1',
    atomic: true,
    chainId: '0x1',
    status: 500,
    receipts: [
      { transactionHash: hash, status: '0x0', logs: [{ data: '0xfeed' }] },
    ],
  };
  const f = injected('wallet_showCallsStatus', [result.id]);
  mockStatus.mockResolvedValueOnce(undefined);
  mockLegacy.mockResolvedValueOnce({ chainId: 1 });
  mockLegacyStatus.mockResolvedValueOnce(result);
  const popup = await f.begin(f.dispatch);
  expect(mockLegacy).toHaveBeenCalledWith(host, result.id);
  expect(f.wallet.recoverStoppedEoaCalls).toHaveBeenCalledWith(
    host,
    result.id,
    expect.any(Function)
  );
  const data = f.createPopup.mock.calls[0][1];
  expect(data).not.toHaveProperty('frameBatch');
  expect(data.callsStatus.receipts[0]).toEqual({
    transactionHash: hash,
    status: '0x0',
    logs: [],
  });
  popup.acknowledgeStatus();
  await expect(popup.pending).resolves.toBeNull();
  expect(mockPrepare).not.toHaveBeenCalled();
});
