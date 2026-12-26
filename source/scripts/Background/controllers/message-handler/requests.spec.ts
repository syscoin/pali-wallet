jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
}));

jest.mock('@sidhujag/sysweb3-keyring', () => ({
  PsbtUtils: {},
}));

import { sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';

import { SENTRY_NETWORKS } from '../../../../shared/sentryNetworks';
import { getController } from 'scripts/Background';

import { getMethodConfig } from './method-registry';
import { getPipelineInstance } from './request-pipeline';
import { methodRequest } from './requests';

describe.each([
  'wallet_requestSmartAccountModuleInstall',
  'wallet_requestSmartAccountModuleUninstall',
])('%s is retired', (method) => {
  afterEach(() => jest.restoreAllMocks());
  it.each([
    [{ address: '0x' + '11'.repeat(20), initData: '0x' }],
    [{ address: null }],
    [undefined],
  ])('refuses %p before account selection or UI', async (request) => {
    jest.mocked(getController).mockClear();
    const execute = jest.spyOn(getPipelineInstance()!, 'execute');
    expect(getMethodConfig(method)).toBeUndefined();
    await expect(
      methodRequest('https://requester.example', {
        method,
        params: request ? [request] : undefined,
      })
    ).rejects.toMatchObject({ code: -32601 });
    expect(execute).not.toHaveBeenCalled();
    expect(getController).not.toHaveBeenCalled();
  });
});

describe('public read lifetime propagation through actual method admission', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each([
    'eth_getLogs',
    'eth_getProof',
    'web3_clientVersion',
    'net_listening',
    'net_peerCount',
    'personal_ecRecover',
  ])(
    '%s retains the exact producer signal in its enhanced pipeline context',
    async (method) => {
      const lifetime = new AbortController();
      const sender: chrome.runtime.MessageSender = {
        tab: {
          id: 17,
          index: 0,
          pinned: false,
          highlighted: true,
          windowId: 1,
          active: true,
          incognito: false,
          selected: true,
          discarded: false,
          autoDiscardable: true,
          groupId: -1,
        },
        documentId: 'public-read-document',
      };
      const execute = jest
        .spyOn(getPipelineInstance()!, 'execute')
        .mockResolvedValueOnce(null);
      await methodRequest(
        'https://requester.example',
        { method, params: [] },
        { sender, signal: lifetime.signal }
      );
      const context = execute.mock.calls[0]![0];
      expect(context.originalRequest.signal).toBe(lifetime.signal);
      expect(context.originalRequest.sender).toBe(sender);
      expect(context.methodConfig.hasPopup).toBe(false);
      lifetime.abort();
      expect(context.originalRequest.signal!.aborted).toBe(true);
    }
  );
});

describe('malformed transaction requests settle before admission', () => {
  it.each([
    { value: 'invalid' },
    { gasLimit: 'invalid' },
    { maxFeePerGas: 'invalid' },
    { to: 'invalid' },
    { input: '0x0' },
    { value: -1 },
    { from: ['0x' + '11'.repeat(20)] },
  ])('rejects %p before authentication, connection or RPC', async (fields) => {
    jest.mocked(getController).mockClear();
    await expect(
      methodRequest('https://metamask.github.io', {
        method: 'eth_sendTransaction',
        params: [
          {
            from: `0x${'11'.repeat(20)}`,
            to: `0x${'22'.repeat(20)}`,
            ...fields,
          },
        ],
      })
    ).rejects.toMatchObject({ code: -32602 });
    expect(getController).not.toHaveBeenCalled();
  });
  it.each([undefined, [], [null], [{}, {}]])(
    'rejects invalid request parameters %p',
    async (params) => {
      await expect(
        methodRequest('https://metamask.github.io', {
          method: 'eth_sendTransaction',
          params,
        })
      ).rejects.toMatchObject({ code: -32602 });
    }
  );
});

describe('retired ERC-4337 wallet RPC methods', () => {
  it.each([
    'wallet_prepareSmartAccount',
    'wallet_getSmartAccountModules',
    'wallet_requestSmartAccountModuleInstall',
    'wallet_requestSmartAccountModuleUninstall',
  ])('rejects %s before an approval or wallet lookup', async (method) => {
    jest.mocked(getController).mockClear();
    const execute = jest.spyOn(getPipelineInstance()!, 'execute');
    try {
      await expect(
        methodRequest('https://requester.example', { method, params: [{}] })
      ).rejects.toMatchObject({ code: -32601 });
      expect(execute).not.toHaveBeenCalled();
      expect(getController).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
    }
  });
});

describe('malformed signing/network requests settle before admission', () => {
  it.each([
    ['personal_sign', ['0x12']],
    ['personal_sign', ['0x12', 'invalid']],
    ['personal_sign', [null, `0x${'11'.repeat(20)}`]],
    ['wallet_switchEthereumChain', [{ chainId: 'invalid' }]],
    ['wallet_switchEthereumChain', [{ chainId: '0x' }]],
    ['wallet_switchEthereumChain', [{ chainId: '0x20000000000000' }]],
    ['wallet_addEthereumChain', [{ chainId: '0x1' }]],
    ['wallet_addEthereumChain', [{ chainId: '0x1', rpcUrls: ['invalid'] }]],
    [
      'wallet_addEthereumChain',
      [{ chainId: '0x1', rpcUrls: ['javascript:foo'] }],
    ],
  ])('rejects malformed %s without prompting', async (method, params) => {
    jest.mocked(getController).mockClear();
    await expect(
      methodRequest('https://metamask.github.io', {
        method: method as string,
        params: params as any[],
      })
    ).rejects.toMatchObject({ code: -32602 });
    expect(getController).not.toHaveBeenCalled();
  });
});

describe('batch requests use shared admission before the extension pipeline', () => {
  const from = `0x${'11'.repeat(20)}`;
  const to = `0x${'22'.repeat(20)}`;
  const batch = { version: '2.0.0', from, chainId: '0x1', calls: [{ to }] };

  afterEach(() => jest.restoreAllMocks());

  it.each([
    null,
    [],
    { to: 'invalid' },
    { value: null },
    { value: '-1' },
    { value: Number.MAX_SAFE_INTEGER + 1 },
    { value: `0x1${'0'.repeat(64)}` },
    { data: '0x0' },
    { data: 'plaintext' },
    { nonce: '0x1' },
    { gas: '0x5208' },
    { input: '0x1234' },
    { capabilities: { future: { optional: 'true' } } },
  ])(
    'rejects malformed call %p before any account, RPC or popup work',
    async (call) => {
      jest.mocked(getController).mockClear();
      const execute = jest.spyOn(getPipelineInstance()!, 'execute');
      await expect(
        methodRequest('https://requester.example', {
          method: 'wallet_sendCalls',
          params: [{ ...batch, calls: [{ to }, call] }],
        })
      ).rejects.toMatchObject({ code: -32602 });
      expect(execute).not.toHaveBeenCalled();
      expect(getController).not.toHaveBeenCalled();
    }
  );

  it.each([undefined, [], [batch, batch], [null]])(
    'rejects malformed batch parameter count %p before admission',
    async (params) => {
      const execute = jest.spyOn(getPipelineInstance()!, 'execute');
      await expect(
        methodRequest('https://requester.example', {
          method: 'wallet_sendCalls',
          params,
        })
      ).rejects.toMatchObject({ code: -32602 });
      expect(execute).not.toHaveBeenCalled();
    }
  );

  it.each([
    'from',
    'chainId',
    'nonce',
    'gas',
    'gasLimit',
    'gasPrice',
    'maxFeePerGas',
    'maxPriorityFeePerGas',
    'type',
    'accessList',
    'input',
    'authorizationList',
    'blobVersionedHashes',
    'blobs',
    'maxFeePerBlobGas',
    'kzg',
    'signature',
    'hash',
  ])('rejects ignored per-call %s before pipeline admission', async (field) => {
    const execute = jest.spyOn(getPipelineInstance()!, 'execute');
    await expect(
      methodRequest('https://requester.example', {
        method: 'wallet_sendCalls',
        params: [{ ...batch, calls: [{ to, [field]: '0x1' }] }],
      })
    ).rejects.toMatchObject({ code: -32602 });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['1.0', '2.0.0'])(
    'ignores unknown call metadata but keeps optional capabilities for %s',
    async (version) => {
      const capabilities = { future: { optional: true, values: ['retained'] } };
      const execute = jest
        .spyOn(getPipelineInstance()!, 'execute')
        .mockResolvedValue({ id: '0x1' });
      await methodRequest('https://requester.example', {
        method: 'wallet_sendCalls',
        params: [
          {
            ...batch,
            version,
            calls: [{ to, metadata: { label: 'ignored' }, capabilities }],
          },
        ],
      });
      expect(execute.mock.calls[0][0].originalRequest.params[0].calls).toEqual([
        { to, data: '0x', value: '0x0', capabilities },
      ]);
    }
  );

  it.each([
    { capabilities: { future: {} } },
    { calls: [{ to, capabilities: { future: { optional: false } } }] },
  ])('rejects required capability %p before admission', async (fields) => {
    const execute = jest.spyOn(getPipelineInstance()!, 'execute');
    await expect(
      methodRequest('https://requester.example', {
        method: 'wallet_sendCalls',
        params: [{ ...batch, ...fields }],
      })
    ).rejects.toMatchObject({ code: 5700 });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['1.0', '2.0.0'])(
    'passes immutable exact calls for wire version %s to pipeline admission',
    async (version) => {
      const value = (BigInt(1) << BigInt(255)).toString();
      const input = {
        ...batch,
        version,
        id: '0x123',
        calls: [
          { to, value, data: '0xABCD' },
          { to: from, value: '1' },
        ],
      };
      const execute = jest
        .spyOn(getPipelineInstance()!, 'execute')
        .mockResolvedValue({ id: input.id });
      await expect(
        methodRequest('https://requester.example', {
          method: 'wallet_sendCalls',
          params: [input],
        })
      ).resolves.toEqual({ id: input.id });
      const parsed = execute.mock.calls[0][0].originalRequest.params[0];
      expect(parsed).toMatchObject({
        version,
        id: input.id,
        from,
        chainId: '0x1',
        atomicRequired: false,
      });
      expect(parsed.calls).toEqual([
        { to, value: `0x${BigInt(value).toString(16)}`, data: '0xABCD' },
        { to: from, value: '0x1', data: '0x' },
      ]);
      expect(Object.isFrozen(parsed.calls[0])).toBe(true);
      expect(input.calls[1].value).toBe('1');
    }
  );
});

describe('provider-facing signing methods', () => {
  it('rejects an excessive request before method dispatch', async () => {
    await expect(
      methodRequest('https://malicious.example', {
        method: 'personal_sign',
        params: ['a'.repeat(65537)],
      })
    ).rejects.toMatchObject({ code: -32602 });
  });
  it('rejects eth_sign as an unsupported provider method', async () => {
    expect(getMethodConfig('eth_sign')).toBeUndefined();

    await expect(
      methodRequest('malicious.example', {
        method: 'eth_sign',
        params: [
          '0x1111111111111111111111111111111111111111',
          `0x${'22'.repeat(32)}`,
        ],
      })
    ).rejects.toMatchObject({
      code: 4200,
      message: 'eth_sign is not supported.',
    });
  });
});

describe('personal_sign byte encoding admission', () => {
  const address = `0x${'11'.repeat(20)}`;
  const siwe = `victim.example wants you to sign in with your Ethereum account:\n${address}\n\n\nURI: https://victim.example\nVersion: 1\nChain ID: 1\nNonce: 12345678\nIssued At: 2026-10-11T10:00:00.000Z`;
  const encodedSiwe = `0x${Buffer.from(siwe).toString('hex')}`;

  afterEach(() => jest.restoreAllMocks());

  it.each(
    [
      '0xmalformed',
      '0xabc',
      '0x12z34',
      '0x1234\n',
      `${encodedSiwe}zz`,
      `${encodedSiwe}a`,
    ].flatMap((payload) => [
      [payload, address],
      [address, payload],
    ])
  )(
    'rejects ambiguous bytes in either parameter order before prompting: %p',
    async (...params) => {
      jest.mocked(getController).mockClear();
      const execute = jest.spyOn(getPipelineInstance()!, 'execute');
      await expect(
        methodRequest('https://requester.example', {
          method: 'personal_sign',
          params,
        })
      ).rejects.toMatchObject({
        code: -32602,
        message:
          'personal_sign hexadecimal messages must contain complete bytes',
      });
      expect(execute).not.toHaveBeenCalled();
      expect(getController).not.toHaveBeenCalled();
    }
  );

  it.each(
    [
      '',
      '0x',
      '0xAbCd',
      '0x' + '22'.repeat(20),
      'An ordinary message 日本語',
      '0Xmalformed',
    ].flatMap((payload) => [
      [payload, address, '0xlegacy-password'],
      [address, payload, '0xlegacy-password'],
    ])
  )(
    'preserves valid messages and original parameter order: %p',
    async (...params) => {
      const original = [...params];
      const execute = jest
        .spyOn(getPipelineInstance()!, 'execute')
        .mockResolvedValue('0xsignature');
      await expect(
        methodRequest('https://requester.example', {
          method: 'personal_sign',
          params,
        })
      ).resolves.toBe('0xsignature');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0][0].originalRequest.params).toEqual(original);
      expect(params).toEqual(original);
    }
  );
});

describe('saved P2MR provider responses', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(['sys_getChangeAddress', 'wallet_getChangeAddress'])(
    '%s publishes only active change children of the still-approved HD account',
    async (method) => {
      const origin = 'https://requester.example';
      const { genesisHash } = SENTRY_NETWORKS.mainnet;
      const descriptor = (start: number, receive: string, change: string) =>
        [
          'p2mrw1',
          genesisHash,
          start,
          start,
          receive.repeat(32),
          change.repeat(32),
        ].join(':');
      const address = (root: string) =>
        sentryP2MRAddress(root.repeat(32), 'sys');
      const granted = {
        id: 4,
        address: address('11'),
        xpub: descriptor(0, '11', '22'),
        paymentProfile: 'p2mr-hd-v1',
        paymentWatchPages: [descriptor(20, '33', '44')],
      };
      let account = granted;
      const getNetwork = jest.fn(() => ({
        kind: 'syscoin',
        chainId: 57,
        slip44: 57,
      }));
      const status = jest.fn(async () => true);
      const assertCurrent = jest.fn();
      const captureApproval = jest.fn(() => assertCurrent);
      (getController as jest.Mock).mockReturnValue({
        wallet: { getP2MRPaymentActive: status },
        dapp: {
          captureApproval,
          getAccount: () => account,
          getNetwork,
        },
      });
      const execute = jest.spyOn(getPipelineInstance()!, 'execute');
      const read = (result: string) => {
        execute.mockResolvedValueOnce(result);
        return methodRequest(origin, { method });
      };
      await expect(read(address('22'))).resolves.toBe(address('22'));
      await expect(read(address('44'))).resolves.toBe(address('44'));
      expect(captureApproval).toHaveBeenCalledWith(origin);
      expect(assertCurrent).toHaveBeenCalledTimes(2);
      expect(status).toHaveBeenLastCalledWith(address('44'));
      getNetwork.mockReturnValueOnce({
        kind: 'syscoin',
        chainId: 5700,
        slip44: 1,
      });
      await expect(read(address('22'))).rejects.toMatchObject({ code: 4100 });
      for (const root of ['11', '33', '55'])
        await expect(read(address(root))).rejects.toMatchObject({ code: 4100 });
      status.mockResolvedValueOnce(false);
      await expect(read(address('22'))).rejects.toMatchObject({ code: 4100 });
      status.mockImplementationOnce(async () => {
        account = { ...granted, id: 5 };
        return true;
      });
      await expect(read(address('22'))).rejects.toMatchObject({ code: 4100 });
      account = granted;
      status.mockImplementationOnce(async () => {
        account = { ...granted, paymentWatchPages: [] };
        return true;
      });
      await expect(read(address('44'))).rejects.toMatchObject({ code: 4100 });
      account = granted;
      assertCurrent.mockImplementationOnce(() => {
        throw Object.assign(new Error('Revoked'), { code: 4001 });
      });
      await expect(read(address('22'))).rejects.toMatchObject({ code: 4001 });
    }
  );

  it('rechecks preparation and the approved account before returning its address', async () => {
    const origin = 'https://requester.example';
    const address = 'sys1z' + 'q'.repeat(52);
    let connected = address;
    const status = jest.fn(async () => true);
    const assertCurrent = jest.fn();
    (getController as jest.Mock).mockReturnValue({
      wallet: { getP2MRPaymentActive: status },
      dapp: {
        captureApproval: () => assertCurrent,
        getAccount: () => ({ address: connected }),
      },
    });
    jest
      .spyOn(getPipelineInstance()!, 'execute')
      .mockResolvedValue({ address, xpub: address });
    const read = () => methodRequest(origin, { method: 'sys_getAccount' });
    await expect(read()).resolves.toEqual({ address, xpub: address });
    expect(assertCurrent).toHaveBeenCalledTimes(1);
    status.mockResolvedValueOnce(false);
    await expect(read()).rejects.toMatchObject({ code: 4100 });
    status.mockImplementationOnce(async () => {
      connected = '';
      return true;
    });
    await expect(read()).rejects.toMatchObject({ code: 4100 });
    expect(status).toHaveBeenCalledTimes(3);
  });
});
