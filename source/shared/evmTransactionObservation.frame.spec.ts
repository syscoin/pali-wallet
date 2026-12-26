import { guardianDeployment } from '../wallet/guardianDeployment.mjs';

import {
  hasSurvivingFrameLogs,
  readEvmReceiptFeeUnits,
  readReportedFrameFee,
} from './evmTransactionObservation';

const from = '0x' + '11'.repeat(20);
const hash = '0x' + 'aa'.repeat(32);
const tx = { from, hash, index: 0, maxTotalFee: '9' };
const url = 'https://rpc-zk.syscoin.org';
const raw = {
  transactionHash: hash,
  transactionIndex: '0x0',
  type: '0x6',
  payer: from,
  from,
  frameFeeAsset: {
    kind: 'prepaidZkSys',
    tank: guardianDeployment.gasTank.address,
  },
  frameFeePaid: '0x9',
  gasUsed: '0x4',
  effectiveGasPrice: '0x2',
};
const fee = (changes: Record<string, unknown>) =>
  readReportedFrameFee({ ...raw, ...changes }, tx, '5757', url);

it('keeps the receipt amount despite integer rounding and separates native and prepaid assets', () => {
  expect(fee({})).toEqual({ units: '9', asset: 'zkSYS', payer: from });
  expect(
    fee({ type: undefined, frameFeeAsset: { kind: 'nativeSys' } })
  ).toEqual({ units: '9', asset: 'SYS', payer: from });
  expect(readEvmReceiptFeeUnits(raw, '5757')).toBeNull();
});
it('uses the signed budget and included base fee for a capped Frame', () => {
  const body = {
    ...tx,
    maxTotalFee: '11',
    gasLimit: BigInt(5),
    maxPriorityFeePerGas: BigInt(4),
  };
  const capped = { ...raw, gasUsed: '0x3', frameFeePaid: '0xb' };
  const observe = (changes: Record<string, unknown>, base = 1) =>
    readReportedFrameFee(
      { ...capped, ...changes },
      body,
      '5757',
      url,
      BigInt(base)
    );
  expect(observe({})?.units).toEqual('11');
  expect(observe({ effectiveGasPrice: '0x3' })?.units).toEqual('11');
  expect(observe({ effectiveGasPrice: '0x1' })).toBeUndefined();
  expect(observe({ frameFeePaid: '0xa' })).toBeUndefined();
  expect(observe({ frameFeePaid: '0x6' })).toBeUndefined();
  expect(observe({ gasUsed: '0x6' })).toBeUndefined();
  expect(observe({}, 3)).toBeUndefined();
  const freeTip = { ...body, maxPriorityFeePerGas: BigInt(0) };
  expect(
    readReportedFrameFee(
      { ...capped, effectiveGasPrice: '0x1', frameFeePaid: '0x3' },
      freeTip,
      '5757',
      url,
      BigInt(1)
    )?.units
  ).toEqual('3');
  expect(
    readReportedFrameFee(capped, freeTip, '5757', url, BigInt(1))
  ).toBeUndefined();
});

it.each([
  ['57', 'https://rpc.syscoin.org', 'SYS'],
  ['5700', 'https://rpc.tanenbaum.io', 'TSYS'],
] as const)(
  'binds a native-only receipt on %s to the sender, actual payer and network',
  (chainId, rpcUrl, asset) => {
    const payer = '0x' + '22'.repeat(20);
    const receipt = { ...raw, payer, frameFeeAsset: { kind: 'nativeSys' } };
    const read = (changes: Record<string, unknown>) =>
      readReportedFrameFee({ ...receipt, ...changes }, tx, chainId, rpcUrl);
    expect(read({})).toEqual({ payer, units: '9', asset });
    expect(readEvmReceiptFeeUnits(receipt, chainId)).toBeNull();
    expect(readReportedFrameFee(receipt, tx, chainId, url)).toBeUndefined();
    expect(
      readReportedFrameFee(receipt, tx, chainId, rpcUrl + '/proxy')
    ).toBeUndefined();
    for (const change of [
      { type: undefined },
      { type: '0x2' },
      { from: payer },
      { payer: undefined },
      { payer: '0x12' },
      { payer: payer.slice(2) },
      { frameFeeAsset: raw.frameFeeAsset },
      { frameFeeAsset: { kind: 'nativeSys', tank: payer } },
      { frameFeePaid: '0xa' },
      { transactionIndex: '0x1' },
      { transactionHash: '0x' + '12'.repeat(32) },
    ])
      expect(read(change)).toBeUndefined();
    expect(fee({ payer })).toBeUndefined();
  }
);

it('reports no fee for a different endpoint, network, position or charge', () => {
  expect(
    readReportedFrameFee(raw, tx, '5757', 'https://rpc.invalid')
  ).toBeUndefined();
  expect(readReportedFrameFee(raw, tx, '57057', url)).toBeUndefined();
  expect(
    readReportedFrameFee(raw, { ...tx, index: NaN }, '5757', url)
  ).toBeUndefined();
  for (const value of [
    { type: '0x2' },
    { from: '0x' + '55'.repeat(20) },
    { payer: undefined },
    { transactionHash: '0x' + '12'.repeat(32) },
    { transactionIndex: '0x1' },
    { frameFeePaid: undefined },
    { frameFeePaid: '0xa' },
    { frameFeePaid: '0x09' },
    { effectiveGasPrice: '0x3' },
    { gasUsed: '0x0' },
    { frameFeeAsset: null },
    { frameFeeAsset: { kind: 'nativeSys', tank: from } },
    { frameFeeAsset: { kind: 'prepaidZkSys', tank: from } },
  ])
    expect(fee(value)).toBeUndefined();
});

it('requires the exact ordered logs of successful frames within a failed transaction', () => {
  const where = {
    transactionHash: hash,
    transactionIndex: '0x0',
    blockNumber: '0x2',
    blockHash: hash,
  };
  const log = {
    ...where,
    address: from,
    topics: [hash],
    data: '0x',
    logIndex: '0x1',
  };
  const second = { ...log, logIndex: '0x2' };
  const ok = { status: '0x1', logs: [log, second] };
  const failed = { status: '0x0', logs: [] };
  const skipped = { status: '0x2', logs: [] };
  const mixed = {
    ...where,
    type: '0x6',
    status: '0x0',
    logs: [log, second],
    frameReceipts: [ok, failed, skipped],
  };
  expect(hasSurvivingFrameLogs(mixed)).toBe(true);
  expect(hasSurvivingFrameLogs({ ...mixed, type: undefined })).toBe(true);
  for (const changes of [
    { status: '0x1' },
    { type: '0x2' },
    { frameReceipts: [ok] },
    { frameReceipts: undefined },
    { frameReceipts: [failed, { ...ok, status: '0x0' }] },
    { frameReceipts: [{ ...ok, status: '0x2' }] },
    { logs: [second, log] },
    { logs: [log] },
    { logs: [log, second, log] },
    { logs: [log, { ...second, data: '0x12' }] },
    { logs: [log, { ...second, topics: [] }] },
    { logs: [{ ...log, removed: true }, second] },
    { transactionIndex: '0x1' },
  ])
    expect(hasSurvivingFrameLogs({ ...mixed, ...changes })).toBe(false);
});

it('checks the whole ordered projection across the 512th log before accepting a retained payment', () => {
  const placement = {
    transactionHash: hash,
    transactionIndex: '0x0',
    blockNumber: '0x2',
    blockHash: hash,
  };
  const logs = Array.from({ length: 513 }, (_, index) => ({
    ...placement,
    address: from,
    topics: [],
    data: '0x',
    logIndex: '0x' + index.toString(16),
  }));
  const success = (items: typeof logs) => ({ status: '0x1', logs: items });
  const failed = { status: '0x0', logs: [] };
  const mixed = {
    ...placement,
    status: '0x0',
    type: '0x6',
    logs,
    frameReceipts: [
      success(logs.slice(0, 512)),
      failed,
      success(logs.slice(512)),
    ],
  };
  expect(hasSurvivingFrameLogs(mixed)).toBe(true);
  expect(
    hasSurvivingFrameLogs({ ...mixed, logs: [...logs.slice(0, 512), logs[0]] })
  ).toBe(false);
  const tooMany = [...logs, ...logs];
  expect(
    hasSurvivingFrameLogs({
      ...mixed,
      logs: tooMany,
      frameReceipts: [success(tooMany), failed],
    })
  ).toBe(false);
});
