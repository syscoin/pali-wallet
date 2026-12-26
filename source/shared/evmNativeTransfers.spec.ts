import { buildAccountHistoryUrl } from './evmExplorer';
import {
  belongsToEvmHistoryAccount,
  EVM_TRANSFER_TOPIC,
  getEvmHistoryDirection,
  markEvmHistoryOrphaned,
  mergeEvmExplorerTransactions,
  selectEvmHistoryRepresentatives,
  getEvmFrameTransfers,
  mapEvmAccountTransaction,
  mapEvmExplorerTransaction,
  NATIVE_TRANSFER_EMITTER,
} from './evmHistory';
import { getEvmTransactionDisplayInfo } from './evmTransactionDisplay';

const from = '0x' + '11'.repeat(20);
const owner = '0x' + '22'.repeat(20);
const outer = '0x' + '33'.repeat(20);
const transfer = {
  from,
  to: owner,
  value: '1000000000000000001',
  logIndex: '13',
};
const frame = {
  blockHash: '0x' + '44'.repeat(32),
  blockNumber: '3',
  hash: '0x' + '55'.repeat(32),
  from: outer,
  to: '',
  type: '6',
  value: '0',
  isError: '0',
  nonce: '7',
  input: '0xdeadbeef',
  nativeTransfers: [transfer],
};
const receiptLog = {
  address: NATIVE_TRANSFER_EMITTER,
  topics: [
    EVM_TRANSFER_TOPIC,
    ...[from, owner].map((a) => '0x' + a.slice(2).padStart(64, '0')),
  ],
  transactionHash: frame.hash,
  blockHash: frame.blockHash,
  blockNumber: 3,
  index: 13,
  data: '0x' + BigInt(transfer.value).toString(16).padStart(64, '0'),
};
it.each([
  [5757, 'explorer-zk.syscoin.org', 'sys'],
  [57, 'explorer.syscoin.org', 'sys'],
  [5700, 'explorer.tanenbaum.io', 'tsys'],
  [57057, 'explorer-zk.tanenbaum.io', 'tsys'],
] as const)(
  'finds a Frame recipient on %s without rewriting the outer transaction',
  async (chain, domain, currency) => {
    const api = 'https://' + domain + '/api';
    const url = buildAccountHistoryUrl(api, owner, 'txlist', 2);
    expect(url.searchParams.get('frame_transfers')).toBe('1');
    expect(url.searchParams.get('frame_candidates')).toBe(
      chain === 57057 ? null : '1'
    );
    expect(url.searchParams.get('page')).toBe('2');
    for (const action of ['tokentx', 'pendingtxlist', 'tokenlist']) {
      const query = buildAccountHistoryUrl(api, owner, action).searchParams;
      expect(query.has('frame_transfers')).toBe(false);
      expect(query.has('frame_candidates')).toBe(false);
    }

    const tx = mapEvmAccountTransaction(frame, chain, owner);
    expect(tx).toMatchObject({
      hash: frame.hash,
      from: outer,
      to: '',
      nonce: 7,
      value: '0',
      nativeTransfers: [{ ...transfer, logIndex: 13 }],
    });
    expect(getEvmHistoryDirection(tx, owner)).toBe('received');
    expect(belongsToEvmHistoryAccount(tx, owner)).toBe(true);
    expect(belongsToEvmHistoryAccount(tx, from)).toBe(true);
    const lookupToken = jest.fn();
    expect(
      await getEvmTransactionDisplayInfo(tx, currency, { lookupToken })
    ).toMatchObject({
      actualSender: from,
      actualRecipient: owner,
      formattedValue: '1.000000000000000001',
      displaySymbol: currency.toUpperCase(),
      isErc20Transfer: false,
    });
    expect(lookupToken).not.toHaveBeenCalled();
  }
);

it('does not infer an indexed native payment from other chains, pending reads or malformed hints', () => {
  expect(
    buildAccountHistoryUrl(
      'https://example.org/api',
      owner,
      'txlist'
    ).searchParams.has('frame_transfers')
  ).toBe(false);
  expect(
    mapEvmExplorerTransaction(frame, 5757).nativeTransfers
  ).toBeUndefined();
  expect(
    mapEvmAccountTransaction(frame, 570, owner).nativeTransfers
  ).toBeUndefined();
  const bad = [
    { type: '2' },
    { isError: '1' },
    { blockHash: '' },
    ...[
      { to: outer },
      { to: null },
      { from: owner },
      { value: '0' },
      { value: '-1' },
      { value: (BigInt(1) << BigInt(256)).toString() },
      { logIndex: '13x' },
    ].map((fields) => ({ nativeTransfers: [{ ...transfer, ...fields }] })),
    { nativeTransfers: [transfer, { ...transfer, value: '42' }] },
  ];
  for (const changes of bad) {
    const tx = mapEvmAccountTransaction({ ...frame, ...changes }, 5757, owner);
    expect(belongsToEvmHistoryAccount(tx, owner)).toBe(false);
  }
});

it('retains two payments with equal values, without picking an arbitrary amount', async () => {
  const event = { ...transfer, logIndex: '23' };
  const tx = mapEvmAccountTransaction(
    { ...frame, nativeTransfers: [event, transfer, event] },
    5757,
    owner
  );
  expect(tx.nativeTransfers).toEqual([
    { ...transfer, logIndex: 13 },
    { ...event, logIndex: 23 },
  ]);
  expect(await getEvmTransactionDisplayInfo(tx, 'sys')).toMatchObject({
    amountUnavailable: true,
    actualRecipient: '',
  });
  expect(getEvmHistoryDirection(tx, owner)).toBe('received');
});

it('uses the complete provider receipt over hints and checks identity before displaying logs', () => {
  const tx = mapEvmAccountTransaction(frame, 5757, owner);
  expect(getEvmFrameTransfers(tx, owner).nativeTransfers).toEqual(
    tx.nativeTransfers
  );
  expect(getEvmFrameTransfers(tx, owner, []).nativeTransfers).toEqual([]);
  for (const changes of [
    { transactionHash: frame.blockHash },
    { blockNumber: 8 },
    { blockHash: frame.hash },
    { removed: true },
    { address: outer },
    { topics: [...receiptLog.topics, frame.hash] },
    { topics: [EVM_TRANSFER_TOPIC, frame.hash, receiptLog.topics[2]] },
  ])
    expect(
      getEvmFrameTransfers(tx, owner, [{ ...receiptLog, ...changes }])
        .nativeTransfers
    ).toEqual([]);
  const replacement = {
    ...receiptLog,
    index: 4,
    data: '0x' + '14'.padStart(64, '0'),
  };
  expect(
    getEvmFrameTransfers(tx, owner, [
      replacement,
      { ...receiptLog, address: outer },
      replacement,
    ]).nativeTransfers
  ).toEqual([{ ...transfer, value: '20', logIndex: 4 }]);
  expect(
    getEvmFrameTransfers(tx, owner, [
      receiptLog,
      { ...receiptLog, index: undefined, logIndex: '0xd' },
    ]).nativeTransfers
  ).toEqual(tx.nativeTransfers);
});

it('only carries a payment across confirmation updates for the same inclusion', async () => {
  const tx = mapEvmAccountTransaction(
    { ...frame, confirmations: 5 },
    5757,
    owner
  );
  const refreshed = mapEvmExplorerTransaction(
    { ...frame, confirmations: 6 },
    5757
  );
  const orphan = markEvmHistoryOrphaned(tx);
  const other = { ...refreshed, blockHash: frame.hash, confirmations: 1 };
  const failed = {
    ...tx,
    ...mapEvmExplorerTransaction(
      { ...frame, confirmations: 5, isError: '1' },
      5757
    ),
  };
  const merge = (observed: typeof tx) =>
    selectEvmHistoryRepresentatives([tx, observed])[0];
  expect(merge(refreshed).nativeTransfers).toEqual(tx.nativeTransfers);
  expect(merge({ ...tx, nativeTransfers: [] }).nativeTransfers).toEqual([]);
  for (const row of [
    orphan,
    merge(orphan),
    merge(other),
    merge(failed),
    failed,
  ]) {
    expect(belongsToEvmHistoryAccount(row, owner)).toBe(false);
    expect(
      (await getEvmTransactionDisplayInfo(row, 'sys')).actualSender
    ).toBeUndefined();
  }
});

it('retains native and token movements in the same Frame without conflating their units', () => {
  const tx = mapEvmAccountTransaction(frame, 5757, owner);
  const debit = {
    ...receiptLog,
    address: outer,
    topics: [EVM_TRANSFER_TOPIC, receiptLog.topics[2], receiptLog.topics[1]],
    data: '0x' + (1234).toString(16).padStart(64, '0'),
    index: 14,
  };
  const logs = [
    receiptLog,
    debit,
    { ...debit, index: 15, topics: [...debit.topics, frame.hash] },
  ];
  expect(getEvmFrameTransfers(tx, owner, logs).nativeTransfers).toEqual(
    tx.nativeTransfers
  );
  expect(getEvmFrameTransfers(tx, owner, logs).tokenTransfers).toEqual([
    {
      from: owner,
      to: from,
      logIndex: 14,
      value: '1234',
      contractAddress: outer,
    },
  ]);
  expect(
    getEvmFrameTransfers(tx, owner, [{ ...debit, data: '0x' + '0'.repeat(64) }])
      .tokenTransfers[0]?.value
  ).toBe('0');
  expect(
    getEvmFrameTransfers(tx, owner, [receiptLog, { ...debit, index: 13 }])
      .tokenTransfers
  ).toEqual([]);
});

it.each([57, 5700, 5757, 57057])(
  'preserves the token amount with its Frame on both feeds on %i',
  async (chainId) => {
    const token = {
      ...frame,
      type: undefined,
      nativeTransfers: undefined,
      from: owner,
      to: from,
      contractAddress: outer,
      tokenDecimal: '3',
      tokenSymbol: 'ZKSYS',
      value: '1234',
    };
    for (const annotate of [false, true]) {
      const join = (item: any, event = token) =>
        mergeEvmExplorerTransactions(
          [mapEvmAccountTransaction(item, chainId, owner)],
          [event],
          chainId,
          annotate
        )[0] as any;
      const mixed = join(frame);
      expect(mixed.tokenTransfer).toMatchObject({
        recipient: from,
        contractAddress: outer,
        value: '1234',
      });
      expect(mixed.nativeTransfers).toEqual([{ ...transfer, logIndex: 13 }]);
      expect(mixed).toMatchObject({ from: outer, to: '', value: '0' });
      expect(getEvmHistoryDirection(mixed, owner)).toBe('received');
      const only = join({ ...frame, nativeTransfers: [] });
      expect(only.nativeTransfers).toEqual([]);
      expect(getEvmHistoryDirection(only, owner)).toBe('sent');
      expect(await getEvmTransactionDisplayInfo(only, 'sys')).toMatchObject({
        actualRecipient: from,
        displaySymbol: 'ZKSYS',
        formattedValue: '1.234',
        isErc20Transfer: true,
      });
      for (const stale of [
        { blockNumber: '8' },
        { blockHash: frame.hash },
        { contractAddress: NATIVE_TRANSFER_EMITTER },
      ]) {
        expect(
          join(frame, { ...token, ...stale }).tokenTransfer
        ).toBeUndefined();
      }
    }
  }
);

it('binds a paged token to the successful Frame on the same chain and block', () => {
  const body = mapEvmAccountTransaction(
    { ...frame, nativeTransfers: [] },
    5757,
    owner
  );
  const token = {
    ...frame,
    ...transfer,
    contractAddress: outer,
    type: undefined,
  };
  const placeholder = (event = token, chainId = 5757) =>
    mergeEvmExplorerTransactions([], [event], chainId, true)[0] as any;
  const join = (initial: any, next: any) =>
    mergeEvmExplorerTransactions([initial], [], 5757, false, [next])[0];
  const credit = placeholder();
  const joined = join(body, credit);
  expect(joined).toMatchObject({
    ...body,
    tokenSender: from,
    tokenRecipient: owner,
    tokenTransfer: credit.tokenTransfer,
  });
  expect(getEvmHistoryDirection(joined, owner)).toBe('received');
  expect(join(credit, body)).toEqual(joined);
  expect(join(body, { ...joined, confirmations: 99 })).toEqual(joined);
  expect(join(body, { ...joined, tokenSender: undefined })).toBe(body);
  expect(join(body, { ...joined, blockHash: frame.hash })).toBe(body);
  expect(body.tokenTransfer).toBeUndefined();
  expect(join(joined, placeholder({ ...token, value: '9' }))).toBe(joined);
  for (const stale of [
    placeholder({ ...token, blockHash: frame.hash }),
    placeholder({ ...token, blockNumber: '4' }),
    placeholder({ ...token, contractAddress: NATIVE_TRANSFER_EMITTER }),
    placeholder(token, 57057),
  ]) {
    expect(join(body, stale)).toBe(body);
    expect(join(stale, body)).toBe(body);
  }
  const failed = mapEvmAccountTransaction(
    { ...frame, isError: '1' },
    5757,
    owner
  );
  expect(join(failed, credit)).toBe(failed);
});

it.each([57, 5700, 5757, 57057])(
  'updates mixed Frame effects for the outer payer without a new block on %i',
  async (chainId) => {
    const payment = { ...frame, from: owner, confirmations: 5 };
    const event = {
      ...payment,
      to: from,
      value: '1234',
      tokenSymbol: 'ABC',
      tokenDecimal: '2',
      contractAddress: outer,
    };
    const mapped = (item: typeof payment) =>
      mapEvmAccountTransaction(item, chainId, owner);
    const join = (item: typeof payment) =>
      mergeEvmExplorerTransactions([mapped(item)], [event], chainId)[0];
    const initial = mapped(payment);
    const mixed = join(payment);
    const only = join({ ...payment, nativeTransfers: [] });
    const select = (...rows: (typeof initial)[]) =>
      selectEvmHistoryRepresentatives(rows)[0];
    const corrected = select(initial, only);
    expect(corrected.nativeTransfers).toEqual([]);
    expect(corrected.tokenTransfer?.value).toBe('1234');
    expect(await getEvmTransactionDisplayInfo(corrected, 'sys')).toMatchObject({
      formattedValue: '12.34',
      displaySymbol: 'ABC',
    });
    const failure = mapped({ ...payment, isError: '1' });
    for (const previous of [mixed, only]) {
      const failed = select(previous, failure);
      expect(failed.isError).toBe('1');
      expect(failed.txreceipt_status).toBe('0');
      expect(failed.nativeTransfers?.length || 0).toBe(0);
      expect(failed.tokenTransfer).toBeUndefined();
      expect(failed.tokenRecipient).toBeUndefined();
      expect(failed.tokenSender).toBeUndefined();
      expect(await getEvmTransactionDisplayInfo(failed, 'sys')).toMatchObject({
        isErc20Transfer: false,
      });
    }
  }
);

it.each([57, 5700, 5757])(
  'keeps an indexed failed Frame on %i as a scoped lookup without crediting a payment',
  (chain) => {
    const row = {
      ...frame,
      isError: '1',
      nativeTransfers: [],
      nativeTransferCandidates: [transfer],
    };
    const tx = mapEvmAccountTransaction(row, chain, owner);
    expect(tx.frameCandidateFor).toBe(owner);
    expect(tx.nativeTransferCandidates).toBeUndefined();
    expect(tx.nativeTransfers).toEqual([]);
    expect(getEvmHistoryDirection(tx, owner)).toBe('unknown');
    expect(belongsToEvmHistoryAccount(tx, owner)).toBe(true);
    expect(belongsToEvmHistoryAccount(tx, from)).toBe(false);
    expect(belongsToEvmHistoryAccount(markEvmHistoryOrphaned(tx), owner)).toBe(
      false
    );
    expect(
      mapEvmAccountTransaction(row, 57057, owner).frameCandidateFor
    ).toBeUndefined();
    for (const overrides of [
      { type: '2' },
      { isError: '0' },
      { blockHash: null },
      { nativeTransferCandidates: [], frameCandidateFor: owner },
      { nativeTransferCandidates: [{ ...transfer, to: outer }] },
    ]) {
      expect(
        mapEvmAccountTransaction({ ...row, ...overrides }, chain, owner)
          .frameCandidateFor
      ).toBeUndefined();
    }
  }
);

it('retains large account-only Frames without persisting a prefix or borrowing its amount', () => {
  const events = Array.from({ length: 513 }, (_, index) => ({
    ...transfer,
    logIndex: String(index),
  }));
  const logs = events.map((_, index) => ({ ...receiptLog, index }));
  const tx = mapEvmAccountTransaction(
    { ...frame, nativeTransfers: events },
    5757,
    owner
  );
  expect(tx.frameCandidateFor).toBe(owner);
  expect(tx.nativeTransfers).toBeUndefined();
  expect(belongsToEvmHistoryAccount(tx, owner)).toBe(true);
  expect(belongsToEvmHistoryAccount(tx, from)).toBe(false);
  expect(getEvmHistoryDirection(tx, owner)).toBe('unknown');
  const verified = getEvmFrameTransfers(tx, owner, logs);
  expect(verified.nativeTransfers.map((event) => event.logIndex)).toEqual(
    logs.map((log) => log.index)
  );
  expect(
    getEvmFrameTransfers(tx, owner, [
      ...logs,
      { ...receiptLog, index: 0, removed: true },
    ]).nativeTransfers
  ).toEqual([]);
  const sparse = logs.map((log, index) =>
    index === 512 ? log : { ...log, topics: [] }
  );
  expect(getEvmFrameTransfers(tx, owner, sparse).nativeTransfers).toEqual([
    { ...transfer, logIndex: 512 },
  ]);
  expect(getEvmFrameTransfers(tx, owner, [...logs, ...logs])).toMatchObject({
    incomplete: true,
    nativeTransfers: [],
    tokenTransfers: [],
  });
  const failed = mapEvmAccountTransaction(
    {
      ...frame,
      isError: '1',
      nativeTransfers: [],
      nativeTransferCandidates: events,
    },
    5757,
    owner
  );
  expect(belongsToEvmHistoryAccount(failed, owner)).toBe(true);
  expect(failed.nativeTransfers).toEqual([]);
  const corrected = mapEvmAccountTransaction(frame, 5757, owner);
  expect(
    selectEvmHistoryRepresentatives([corrected, tx])[0].nativeTransfers
  ).toBeUndefined();
  expect(
    selectEvmHistoryRepresentatives([tx, corrected])[0].frameCandidateFor
  ).toBeUndefined();
  expect(belongsToEvmHistoryAccount(markEvmHistoryOrphaned(tx), owner)).toBe(
    false
  );
});
