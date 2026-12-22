jest.unmock('syscoinjs-lib');

import { SyscoinTransactionsCore } from '@sidhujag/sysweb3-keyring/cjs/transactions/syscoin-core.js';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { utils as syscoinUtils } from 'syscoinjs-lib';
import { bufferUtils } from 'syscointx-js';

import { capturePsbtEnvelope } from '../shared/psbtEnvelope';

import {
  capturePsbtAssetMetadata,
  preparePsbtApproval,
  psbtAssetMetadataUrl,
  verifyPsbtEnvelope,
  type PsbtApprovalHost,
} from './psbtApprovals';
import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';
import type { UtxoSignedRecords } from './utxoSignedRecords';

const bitcoin = syscoinUtils.bitcoinjs;
const outputNetwork = bitcoin.networks.bitcoin;
const key = bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 12), {
  network: outputNetwork,
});
const payer = bitcoin.payments.p2wpkh({
  pubkey: key.publicKey,
  network: outputNetwork,
});
const recipient = bitcoin.payments.p2wpkh({
  hash: Buffer.alloc(20, 13),
  network: outputNetwork,
});
const network = Object.freeze({
  kind: 'syscoin',
  chainId: 0,
  slip44: 0,
  currency: 'btc',
  url: 'https://blockbook.invalid',
  utxoBackendChain: 'main',
});

function fixture(partial = false, asset = false) {
  const allocations = asset
    ? bitcoin.payments.embed({
        data: [
          bufferUtils.serializeAssetAllocations([
            {
              assetGuid: '123456',
              values: [{ n: 0, value: new syscoinUtils.BN('25') }],
            },
          ]),
        ],
      }).output
    : undefined;
  const previous = new bitcoin.Transaction();
  previous.addInput(Buffer.alloc(32, 1), 0);
  previous.addOutput(payer.output, BigInt(100_000));
  if (asset) {
    previous.version = 142;
    previous.addOutput(allocations!, BigInt(0));
  }
  const psbt = new bitcoin.Psbt({ network: outputNetwork });
  psbt.addInput({
    hash: previous.getId(),
    index: 0,
    sequence: 0xfffffffd,
    witnessUtxo: { script: payer.output, value: BigInt(100_000) },
  });
  psbt.addOutput({ address: recipient.address, value: BigInt(99_000) });
  if (asset) {
    psbt.setVersion(142);
    psbt.addUnknownKeyValToInput(0, {
      key: Buffer.from('assetInfo'),
      value: Buffer.from(JSON.stringify({ assetGuid: '123456', value: '25' })),
    });
    psbt.addOutput({ script: allocations!, value: BigInt(0) });
  }
  const envelope = PsbtUtils.toPali(psbt);
  let current = true,
    protectedInput = false;
  const events: string[] = [];
  const check = jest.fn(() => {
    if (!current) throw new Error('Original approval retired');
  });
  const state = {
    activeNetwork: network,
    activeAccountId: 0,
    activeAccountType: 'Imported',
    accounts: {
      Imported: { 0: { id: 0, address: payer.address, xpub: payer.address } },
    },
  };
  // The real selected-account SDK dispatch, with an offline test custody signer.
  const sign = jest.fn(async (value) => {
    events.push('sign');
    value.signInput(0, key);
    if (!partial) value.finalizeAllInputs();
    return value;
  });
  const Syscoin = jest.requireActual('syscoinjs-lib').SyscoinJSLib;
  const sdk = new SyscoinTransactionsCore(
    () =>
      ({ hd: { sign } } as unknown as ReturnType<
        ConstructorParameters<typeof SyscoinTransactionsCore>[0]
      >),
    () => ({ main: new Syscoin(undefined, network.url, outputNetwork) }),
    () => state as never,
    {},
    () => check,
    'session',
    check
  );
  const readFetch = jest.fn(async (url: string) => {
    if (url === network.url + '/api/v2/') {
      const reply = Response.json({ blockbook: {} });
      Object.defineProperty(reply, 'url', { value: url });
      return reply;
    }
    if (url !== `${network.url}/api/v2/tx/${previous.getId()}`)
      throw new Error('Unexpected read');
    const reply = Response.json({ hex: previous.toHex() });
    Object.defineProperty(reply, 'url', { value: url });
    return reply;
  });
  const records = {
    admit: jest.fn(async (_session, _record, submit) => {
      events.push('journal');
      return submit(
        async () => undefined,
        () => undefined
      );
    }),
    acknowledge: jest.fn(async () => {
      events.push('ack');
    }),
  };
  const post = jest.fn(async (url: string, init: RequestInit) => {
    events.push('POST');
    const transaction = bitcoin.Transaction.fromHex(init.body as string);
    const reply = Response.json({ result: transaction.getId() });
    Object.defineProperty(reply, 'url', { value: url });
    return reply;
  });
  const disclose = jest.fn(() => {
    events.push('disclose');
  });
  const host: PsbtApprovalHost = {
    network,
    sdk,
    assertCurrent: check,
    assertSoftwareSpend: jest.fn(check),
    withRead: async (guard, signal, operation) => {
      guard();
      const read = createOwnedUtxoBlockbookRead(
        {
          kind: 'wallet',
          address: payer.address,
          xpub: payer.address,
          url: network.url,
        },
        signal,
        guard,
        readFetch
      );
      const result = await operation(read);
      guard();
      return result;
    },
    assertUnprotected: jest.fn(async (_resolve, guard) => {
      guard();
      if (protectedInput) throw new Error('Protected collateral');
    }),
    withSignatureRelease: async (operation) => operation(disclose),
    fee: {
      verify: jest.fn(async (_psbt, _capability, guard) => {
        guard();
        return null;
      }),
      acquire: jest.fn(() => {
        throw new Error('Unsupported Sentry fee');
      }),
    },
    readAssetMetadata: jest.fn(async () => ({
      asset: {
        assetGuid: '123456',
        symbol: 'SYSX',
        assetType: 'SYSX',
        decimals: 8,
      },
    })),
    broadcast: {
      owner: () => ({
        chainId: 0,
        slip44: 0,
        genesisHash:
          '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
        account: { id: 0, type: 'Imported', xpub: payer.address },
      }),
      records: records as unknown as UtxoSignedRecords,
      session: {
        keyring: {
          getPrivateRecordProfileId: async () => 'ab'.repeat(32),
          encryptPrivateRecord: async () => {
            throw new Error('Journal stub owns persistence');
          },
          decryptPrivateRecord: async () => {
            throw new Error('Journal stub owns persistence');
          },
        },
        assertCurrent: check,
      },
      withAdmission: (operation) => operation(post),
    },
  };
  const prepare = (method: 'sys_sign' | 'sys_signAndSend' = 'sys_sign') =>
    preparePsbtApproval(host, {
      method,
      origin: 'https://dapp.invalid',
      psbt: envelope,
      feeAuthorization: null,
    });
  return {
    psbt,
    envelope,
    host,
    sdk,
    prepare,
    sign,
    records,
    post,
    events,
    disclose,
    readFetch,
    retire: () => {
      current = false;
    },
    protect: () => {
      protectedInput = true;
    },
  };
}

it('cancels a throttled parent pair without querying the remaining inputs or publishing more progress', async () => {
  jest.useFakeTimers();
  try {
    const f = fixture();
    const owner = new AbortController();
    const onProgress = jest.fn();
    const firstParent = f.readFetch.getMockImplementation()!;
    const additionalParents = [2, 3, 4].map((byte) => {
      const tx = new bitcoin.Transaction();
      tx.addInput(Buffer.alloc(32, byte), 0);
      tx.addOutput(payer.output, BigInt(100_000));
      f.psbt.addInput({ hash: tx.getId(), index: 0, witnessUtxo: tx.outs[0] });
      return `${network.url}/api/v2/tx/${tx.getId()}`;
    });
    f.readFetch.mockImplementation(async (url) =>
      additionalParents.includes(url)
        ? new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
        : firstParent(url)
    );
    const pending = f.host.withRead(
      f.host.assertCurrent,
      owner.signal,
      (read) =>
        verifyPsbtEnvelope(
          network,
          PsbtUtils.toPali(f.psbt),
          read,
          f.host.assertCurrent,
          onProgress
        )
    );
    const rejected = expect(pending).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(0);
    expect(f.readFetch.mock.calls.map(([url]) => url)).toEqual([
      network.url + '/api/v2/',
      expect.stringMatching(/\/api\/v2\/tx\//),
      ...additionalParents.slice(0, 2),
    ]);
    expect(onProgress.mock.calls).toEqual([
      [0, 4],
      [1, 4],
    ]);
    owner.abort();
    await rejected;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(f.readFetch).toHaveBeenCalledTimes(4);
    expect(onProgress.mock.calls).toEqual([
      [0, 4],
      [1, 4],
    ]);
  } finally {
    jest.useRealTimers();
  }
});

function bridgeBurnFixture(prefixed: boolean, displayedByte = 0x22) {
  const f = fixture();
  const allocations = (n: number) =>
    bufferUtils.serializeAssetAllocations([
      {
        assetGuid: '123',
        values: [{ n, value: new syscoinUtils.BN('100000000') }],
      },
    ]);
  const previous = new bitcoin.Transaction();
  previous.version = 142;
  previous.addInput(Buffer.alloc(32, 7), 0);
  previous.addOutput(payer.output, BigInt(100_000));
  previous.addOutput(
    bitcoin.payments.embed({ data: [allocations(0)] }).output!,
    BigInt(0)
  );
  const destination = Buffer.alloc(20, 0x22);
  const payload = Buffer.concat([
    allocations(1),
    bufferUtils.serializeAllocationBurn({ ethaddress: destination }),
  ]);
  // Parseable legacy allocations/address whose first four bytes are the Core
  // witness marker. Core skips this entire push before selecting the payload.
  const decoy = Buffer.concat([
    Buffer.from([0xaa, 0x21, 0xa9, 0xed, 0]),
    Buffer.alloc(168 * 2 + 169 * 2),
    Buffer.from([20]),
    Buffer.alloc(20, displayedByte),
  ]);
  const script = bitcoin.payments.embed({
    data: prefixed ? [decoy, payload] : [payload],
  }).output!;
  const psbt = new bitcoin.Psbt({ network: outputNetwork });
  psbt.setVersion(141);
  psbt.addInput({
    hash: previous.getId(),
    index: 0,
    witnessUtxo: previous.outs[0],
    unknownKeyVals: [
      {
        key: Buffer.from('assetInfo'),
        value: Buffer.from(
          JSON.stringify({ assetGuid: '123', value: '100000000' })
        ),
      },
    ],
  });
  psbt.addOutput({ address: recipient.address, value: BigInt(99_000) });
  psbt.addOutput({ script, value: BigInt(0) });
  Object.assign(f.envelope, PsbtUtils.toPali(psbt));
  f.readFetch.mockImplementation(async (url) => {
    expect(url).toBe(`${network.url}/api/v2/tx/${previous.getId()}`);
    const response = Response.json({ hex: previous.toHex() });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  });
  jest.mocked(f.host.readAssetMetadata).mockResolvedValue({
    asset: {
      assetGuid: '123',
      assetType: 'ERC20',
      contract: '0x' + '44'.repeat(20),
      originDecimals: 18,
      decimals: 8,
      symbol: 'T',
    },
  });
  return {
    ...f,
    psbt,
    destination: '0x' + destination.toString('hex'),
    script,
  };
}

it.each(['sys_sign', 'sys_signAndSend'] as const)(
  'refuses a Core-selected bridge destination disagreement before %s can reach a signer',
  async (method) => {
    const f = bridgeBurnFixture(true, 0x11);
    expect(f.script).toHaveLength(731);
    expect(f.sdk.decodeRawTransaction(f.envelope).syscoin.burn.ethaddress).toBe(
      '11'.repeat(20)
    );
    await expect(f.prepare(method)).rejects.toThrow(
      'Unable to verify Syscoin bridge burn destination'
    );
    expect(f.sign).not.toHaveBeenCalled();
    expect(f.disclose).not.toHaveBeenCalled();
    expect(f.records.admit).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
  }
);

it.each([false, true])(
  'preserves the verified bridge destination and exact signed bytes (witness-prefixed %s)',
  async (prefixed) => {
    const f = bridgeBurnFixture(prefixed);
    const pending = await f.prepare();
    expect(pending.review).toMatchObject({
      burnDestination: f.destination,
      feeSatoshis: '1000',
      outputs: [
        { assets: [] },
        {
          assets: [
            {
              assetGuid: '123',
              rawAmount: '100000000',
              amount: '1',
              symbol: 'T',
              isBurn: true,
            },
          ],
        },
      ],
    });
    const original = Buffer.from(f.psbt.data.globalMap.unsignedTx.toBuffer());
    const signed = PsbtUtils.fromPali(await pending.approve(), network);
    expect(Buffer.from(signed.data.globalMap.unsignedTx.toBuffer())).toEqual(
      original
    );
    expect(signed.data.inputs[0].finalScriptWitness).toBeDefined();
    expect(f.sign).toHaveBeenCalledTimes(1);
    expect(f.disclose).toHaveBeenCalledTimes(1);
    expect(f.post).not.toHaveBeenCalled();
    pending.dispose();
  }
);

it('does not sign a bridge review after its owner retires', async () => {
  const f = bridgeBurnFixture(true);
  const pending = await f.prepare();
  f.retire();
  await expect(pending.approve()).rejects.toThrow('Original approval retired');
  expect(f.sign).not.toHaveBeenCalled();
  expect(f.disclose).not.toHaveBeenCalled();
  expect(f.post).not.toHaveBeenCalled();
  pending.dispose();
});

it.each([false, true])(
  'returns structured SDK PSBT bytes without broadcasting (partial %s)',
  async (partial) => {
    const f = fixture(partial);
    const pending = await f.prepare();
    expect(pending.review).toMatchObject({
      origin: 'https://dapp.invalid',
      method: 'sys_sign',
      feeSatoshis: '1000',
      complete: false,
      inputs: [
        {
          txid: Buffer.from(f.psbt.txInputs[0].hash).reverse().toString('hex'),
          vout: 0,
          valueSatoshis: '100000',
        },
      ],
      outputs: [
        {
          index: 0,
          address: recipient.address,
          valueSatoshis: '99000',
          assets: [],
        },
      ],
    });
    const signed = await pending.approve();
    expect(Object.keys(signed).sort()).toEqual(['assets', 'psbt']);
    const actual = PsbtUtils.fromPali(signed, network);
    expect(
      actual.data.inputs[0][partial ? 'partialSig' : 'finalScriptWitness']
    ).toBeDefined();
    expect(f.sign).toHaveBeenCalledTimes(1);
    expect(f.disclose).toHaveBeenCalledTimes(1);
    expect(f.records.admit).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
    expect(pending.disposition()).toEqual({ transactionNotBroadcast: true });
    await expect(pending.approve()).rejects.toThrow('already used');
    pending.dispose();
  }
);

it('submits only explicit complete sign-and-send through the existing durable journal', async () => {
  const f = fixture();
  const pending = await f.prepare('sys_signAndSend');
  const result = await pending.approve();
  if (!('txid' in result))
    throw new Error('Expected explicit submission result');
  expect(result).toMatchObject({
    txid: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(f.events).toEqual(['sign', 'disclose', 'journal', 'POST', 'ack']);
  const record = f.records.admit.mock.calls[0][1];
  expect(record).toMatchObject({
    operation: 'external',
    url: `${network.url}/api/v2/sendtx/`,
    feeSatoshis: '1000',
    txid: result.txid,
  });
  expect(f.post.mock.calls[0][1].body).toBe(record.rawTransaction);
  expect(pending.disposition()).toEqual({
    transactionNotBroadcast: false,
    txid: result.txid,
  });
  pending.dispose();
});

it.each(['ack', 'lost reply'] as const)(
  'keeps exact POST disposition through retirement and %s',
  async (outcome) => {
    const f = fixture();
    const entered = Promise.withResolvers<string>();
    const response = Promise.withResolvers<Response>();
    f.post.mockImplementation((url, init) => {
      entered.resolve(bitcoin.Transaction.fromHex(init.body as string).getId());
      return response.promise;
    });
    const pending = await f.prepare('sys_signAndSend');
    const approval = pending.approve();
    const txid = await entered.promise;
    const observed = pending.disposition();
    expect(observed).toEqual({ transactionNotBroadcast: false, txid });
    expect(Object.isFrozen(observed)).toBe(true);
    pending.dispose();
    f.retire();
    if (outcome === 'ack') {
      const reply = Response.json({ result: txid });
      Object.defineProperty(reply, 'url', {
        value: `${network.url}/api/v2/sendtx/`,
      });
      response.resolve(reply);
      await expect(approval).resolves.toEqual({ txid });
    } else {
      response.reject(new Error('Reply lost'));
      await expect(approval).rejects.toMatchObject({
        code: 'UTXO_SUBMISSION_UNKNOWN',
        transactionNotBroadcast: false,
        txid,
      });
    }
    expect(pending.disposition()).toEqual(observed);
  }
);

it('proves no POST when retirement wins while the journal admission is held', async () => {
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const admit = f.records.admit.getMockImplementation()!;
  f.records.admit.mockImplementation(async (...args) => {
    entered.resolve();
    await resume.promise;
    return admit(...args);
  });
  const pending = await f.prepare('sys_signAndSend');
  const approval = pending.approve();
  await entered.promise;
  pending.dispose();
  resume.resolve();
  await expect(approval).rejects.toMatchObject({
    transactionNotBroadcast: true,
  });
  expect(pending.disposition()).toEqual({ transactionNotBroadcast: true });
  expect(f.post).not.toHaveBeenCalled();
});

it('preserves the mandatory private journal session guard alongside request authority', async () => {
  const f = fixture();
  f.host.broadcast.session.assertCurrent = () => {
    throw new Error('Private journal lease retired');
  };
  const pending = await f.prepare('sys_signAndSend');
  await expect(pending.approve()).rejects.toMatchObject({
    transactionNotBroadcast: true,
  });
  expect(pending.disposition()).toEqual({ transactionNotBroadcast: true });
  expect(f.post).not.toHaveBeenCalled();
  pending.dispose();
});

it.each([
  [137, 'sign PoDA PSBTs for external submission'],
  [81, 'Sentry operations require sys_sign'],
] as const)(
  'keeps version %s explicitly sign-only before the signer',
  async (version, message) => {
    const f = fixture();
    f.envelope.psbt = PsbtUtils.toPali(f.psbt.setVersion(version)).psbt;
    await expect(f.prepare('sys_signAndSend')).rejects.toThrow(message);
    expect(f.sign).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
  }
);

it('uses verified allocation amounts and fresh observed metadata, never envelope metadata', async () => {
  const f = fixture(false, true);
  f.envelope.assets = JSON.stringify([
    ['123456', { decimals: 0, symbol: 'FAKE' }],
  ]);
  const pending = await f.prepare();
  expect(pending.review.outputs[0].assets).toEqual([
    {
      assetGuid: '123456',
      rawAmount: '25',
      amount: '0.00000025',
      symbol: 'SYSX',
      isBurn: false,
    },
  ]);
  expect(pending.review.transactionOptions).toEqual({ rbf: true, zdag: false });
  jest.mocked(f.host.readAssetMetadata).mockResolvedValueOnce({
    asset: {
      assetGuid: '123456',
      symbol: 'Changed',
      assetType: 'SYSX',
      decimals: 8,
    },
  });
  await expect(pending.approve()).rejects.toThrow('metadata changed');
  expect(f.sign).not.toHaveBeenCalled();
  expect(f.disclose).not.toHaveBeenCalled();
  expect(f.host.readAssetMetadata).toHaveBeenCalledTimes(2);
  pending.dispose();
});

it('retains partial sign-only semantics but refuses to submit incomplete signatures', async () => {
  const f = fixture(true);
  const pending = await f.prepare('sys_signAndSend');
  await expect(pending.approve()).rejects.toThrow();
  expect(f.sign).toHaveBeenCalledTimes(1);
  expect(f.records.admit).not.toHaveBeenCalled();
  expect(f.post).not.toHaveBeenCalled();
  pending.dispose();
});

it('captures original request bytes instead of following a later caller mutation', async () => {
  const f = fixture();
  const pending = await f.prepare();
  f.envelope.psbt = PsbtUtils.toPali(f.psbt.setLocktime(99)).psbt;
  const result = await pending.approve();
  expect(PsbtUtils.fromPali(result, network).locktime).toBe(0);
  pending.dispose();
});

it.each(['unsigned', 'owner', 'collateral'] as const)(
  'refuses disclosure after the signer changes %s',
  async (change) => {
    const f = fixture();
    const sign = f.sign.getMockImplementation()!;
    f.sign.mockImplementation(async (psbt) => {
      const signed = await sign(psbt);
      if (change === 'owner') f.retire();
      if (change === 'collateral') f.protect();
      if (change === 'unsigned') {
        const changed = new bitcoin.Psbt({ network: outputNetwork });
        changed.addInput({
          hash: signed.txInputs[0].hash,
          index: 0,
          witnessUtxo: { script: payer.output, value: BigInt(100_000) },
        });
        changed.addOutput({
          address: recipient.address,
          value: BigInt(98_000),
        });
        return changed;
      }
      return signed;
    });
    const pending = await f.prepare();
    await expect(pending.approve()).rejects.toThrow();
    expect(f.disclose).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
    pending.dispose();
  }
);

it.each(['retired', 'disposed'] as const)(
  'does not sign after a %s review',
  async (state) => {
    const f = fixture();
    const pending = await f.prepare();
    if (state === 'retired') f.retire();
    else pending.dispose();
    await expect(pending.approve()).rejects.toThrow();
    expect(f.sign).not.toHaveBeenCalled();
    expect(f.disclose).not.toHaveBeenCalled();
    pending.dispose();
  }
);

it('rejects a Sentry fee submission before querying funding parents', async () => {
  const f = fixture();
  f.psbt.setVersion(82);
  await expect(
    preparePsbtApproval(f.host, {
      method: 'sys_signAndSend',
      origin: 'https://dapp.invalid',
      psbt: PsbtUtils.toPali(f.psbt),
      feeAuthorization: null,
    })
  ).rejects.toThrow('Sentry operations require sys_sign for fee inputs');
  expect(f.readFetch).not.toHaveBeenCalled();
  expect(f.host.fee.verify).not.toHaveBeenCalled();
});
it('refuses a fee-tagged request when the required host adapter cannot authorize it', async () => {
  const f = fixture();
  await expect(
    preparePsbtApproval(f.host, {
      method: 'sys_sign',
      origin: 'https://dapp.invalid',
      psbt: f.envelope,
      feeAuthorization: 'not-a-capability',
    })
  ).rejects.toThrow('SENTRY_FEE_AUTHORIZATION_REQUIRED');
  expect(f.sign).not.toHaveBeenCalled();
  expect(f.host.fee.acquire).not.toHaveBeenCalled();
});

it('requires explicit fee and signature-release host ports', async () => {
  const f = fixture();
  await expect(
    preparePsbtApproval(
      { ...f.host, fee: undefined } as unknown as PsbtApprovalHost,
      {
        method: 'sys_sign',
        origin: 'https://dapp.invalid',
        psbt: f.envelope,
        feeAuthorization: null,
      }
    )
  ).rejects.toThrow('Explicit PSBT signing ports');
  expect(f.readFetch).not.toHaveBeenCalled();
});

it('keeps canonical metadata parsing shared and refuses dapp or other-GUID substitutes', () => {
  const asset = {
    assetGuid: '123456',
    symbol: 'SYSX',
    assetType: 'SYSX',
    decimals: 8,
  };
  expect(capturePsbtAssetMetadata('123456', { asset })).toEqual(asset);
  expect(() => capturePsbtAssetMetadata('123456', asset)).toThrow(
    'Unable to verify'
  );
  expect(() =>
    capturePsbtAssetMetadata('123456', {
      asset: { ...asset, assetGuid: '123457' },
    })
  ).toThrow('Unable to verify');
  expect(
    psbtAssetMetadataUrl('https://blockbook.invalid/prefix/', '123456')
  ).toBe('https://blockbook.invalid/prefix/api/v2/asset/123456?details=basic');
  expect(() => psbtAssetMetadataUrl(network.url, '../123456')).toThrow(
    'Invalid asset GUID'
  );
});

it('captures the bounded two-string envelope before the full SDK parser', () => {
  const f = fixture();
  expect(capturePsbtEnvelope(f.envelope)).toEqual(f.envelope);
  expect(() => capturePsbtEnvelope({ psbt: f.envelope.psbt })).toThrow(
    'Invalid PSBT envelope'
  );
  expect(() =>
    capturePsbtEnvelope({ psbt: 'x'.repeat(800_000), assets: '[]' })
  ).toThrow('work limits');
});

function paymentTransfer(version: 138 | 139 | 140 | 141, fault = '') {
  const f = fixture();
  const sys = syscoinUtils.syscoinNetworks.mainnet;
  const address = bitcoin.address.toBech32(Buffer.alloc(32, 35), 2, sys.bech32);
  const script = Buffer.from('5220' + '23'.repeat(32), 'hex');
  const sender = { ...network, chainId: 57, slip44: 57, currency: 'sys' };
  const asset = { assetGuid: '123456', value: '125000000' };
  const allocation = (n: number, value = asset.value) =>
    bufferUtils.serializeAssetAllocations([
      {
        assetGuid: asset.assetGuid,
        values: [{ n, value: new syscoinUtils.BN(value) }],
      },
    ]);
  const embed = (...data: Buffer[]) =>
    bitcoin.payments.embed({ data: [Buffer.concat(data)] }).output!;
  const parent = new bitcoin.Transaction();
  parent.addInput(Buffer.alloc(32, 7), 0);
  parent.addOutput(script, BigInt(version === 139 ? 125_100_000 : 100_000));
  if (version !== 140) {
    parent.version = 142;
    parent.addOutput(embed(allocation(0)), BigInt(0));
  }
  if (fault === 'sponsor') parent.addOutput(payer.output, BigInt(25_000));
  const psbt = new bitcoin.Psbt({ network: sys });
  psbt.setVersion(version);
  psbt.addInput({
    hash: parent.getId(),
    index: 0,
    witnessUtxo: parent.outs[0],
    ...(fault !== 'missing' && { nonWitnessUtxo: parent.toBuffer() }),
  });
  if (version !== 140)
    psbt.addUnknownKeyValToInput(0, {
      key: Buffer.from('assetInfo'),
      value: Buffer.from(JSON.stringify(asset)),
    });
  if (fault === 'sponsor')
    psbt.addInput({
      hash: parent.getId(),
      index: 1,
      witnessUtxo: parent.outs[1],
      nonWitnessUtxo: parent.toBuffer(),
    });
  if (version === 138)
    psbt.addOutput({
      script,
      value: BigInt(fault === 'amount' ? '125000001' : asset.value),
    });
  psbt.addOutput({
    script: fault === 'foreign' ? payer.output : script,
    value: BigInt(99_000),
  });
  const trailer =
    version === 139
      ? Buffer.alloc(0)
      : version === 140
      ? bufferUtils.serializeMintSyscoin({
          ethtxid: Buffer.alloc(32, 1),
          blockhash: Buffer.alloc(32, 2),
          txpos: 0,
          txparentnodes: Buffer.alloc(32, 3),
          txpath: Buffer.from([1]),
          receiptpos: 0,
          receiptparentnodes: Buffer.alloc(32, 4),
          txroot: Buffer.alloc(32, 5),
          receiptroot: Buffer.alloc(32, 6),
        })
      : bufferUtils.serializeAllocationBurn({
          ethaddress:
            version === 141 ? Buffer.alloc(20, 0x22) : Buffer.alloc(0),
        });
  psbt.addOutput({
    script: embed(
      version === 139
        ? allocation(0, fault === 'amount' ? '249999999' : '250000000')
        : allocation(version === 140 ? 0 : psbt.txOutputs.length),
      fault === 'truncated' ? trailer.subarray(0, -1) : trailer,
      fault === 'extra' ? Buffer.from([0]) : Buffer.alloc(0)
    ),
    value: version === 139 ? BigInt(asset.value) : BigInt(0),
  });
  if (fault === 'final')
    psbt.updateInput(0, { finalScriptWitness: Buffer.from([1, 1, 1]) });
  const Syscoin = jest.requireActual('syscoinjs-lib').SyscoinJSLib;
  const decoder = new Syscoin(undefined, sender.url, sys);
  const sign = jest
    .spyOn(f.sdk, 'signPSBT')
    .mockImplementation(async (input) => input.psbt);
  jest.spyOn(f.sdk, 'decodeRawTransaction').mockImplementation((envelope) => {
    const result = decoder.decodeRawTransaction(
      PsbtUtils.fromPali(envelope, sender)
    );
    if (fault === 'display')
      result.vout[0].scriptPubKey.addresses = [payer.address];
    return result;
  });
  if (fault === 'missing')
    f.readFetch.mockRejectedValue(new Error('Missing parent'));
  const withRead = f.host.withRead;
  const host: PsbtApprovalHost = {
    ...f.host,
    network: sender,
    paymentAddress: fault === 'account' ? payer.address : address,
    withRead: (check, signal, run) =>
      withRead(check, signal, (read) =>
        run({ ...read, assertP2MRPaymentActive: async () => undefined })
      ),
  };
  return {
    address,
    script,
    sign,
    prepare: () =>
      preparePsbtApproval(host, {
        method: 'sys_sign',
        origin: 'https://dapp.invalid',
        psbt: PsbtUtils.toPali(psbt),
        feeAuthorization: null,
      }),
  };
}

it.each([138, 139, 140, 141] as const)(
  'binds version %i to owned parents, reviewed SYSX, payout and miner fee',
  async (version) => {
    const f = paymentTransfer(version);
    const pending = await f.prepare();
    expect(f.sign).not.toHaveBeenCalled();
    expect(pending.review.feeSatoshis).toBe('1000');
    expect(pending.review.sysxConversionSatoshis).toBe(
      version === 139 ? '125000000' : undefined
    );
    expect(pending.review.outputs[0]).toMatchObject({
      address: f.address,
      valueSatoshis: version === 138 ? '125000000' : '99000',
    });
    expect(pending.review.outputs.flatMap((o) => o.assets)).toEqual([
      {
        assetGuid: '123456',
        rawAmount: version === 139 ? '250000000' : '125000000',
        amount: version === 139 ? '2.5' : '1.25',
        isBurn: version === 138 || version === 141,
        symbol: 'SYSX',
      },
    ]);
    await pending.approve();
    const [input, read] = f.sign.mock.calls[0]!;
    expect(read?.reviewedSysxTransfer).toEqual({
      version,
      chainId: 57,
      recipient:
        version === 141 ? '0x' + '22'.repeat(20) : f.script.toString('hex'),
      amount: '125000000',
      feeSatoshis: '1000',
      unsignedHash: pending.review.unsignedHash,
    });
    expect(
      PsbtUtils.fromPali(input.psbt, { ...network, chainId: 57, slip44: 57 })
        .data.inputs[0].nonWitnessUtxo
    ).toBeDefined();
    pending.dispose();
  }
);

it.each([
  [138, 'amount'],
  [138, 'extra'],
  [138, 'sponsor'],
  [139, 'amount'],
  [139, 'extra'],
  [139, 'sponsor'],
  [139, 'foreign'],
  [140, 'truncated'],
  [140, 'account'],
  [140, 'foreign'],
  [140, 'display'],
  [140, 'missing'],
  [140, 'final'],
  [140, 'sponsor'],
  [141, 'sponsor'],
] as const)(
  'refuses mismatched version %i SYSX %s before approval',
  async (version, fault) => {
    const f = paymentTransfer(version, fault);
    await expect(f.prepare()).rejects.toThrow();
    expect(f.sign).not.toHaveBeenCalled();
  }
);
