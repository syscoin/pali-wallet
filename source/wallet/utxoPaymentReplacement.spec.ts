jest.unmock('syscoinjs-lib');

import {
  derivePaymentSuccessor,
  derivePaymentWindow,
  signPaymentWindowPsbt,
} from '@sidhujag/sysweb3-keyring/cjs/payment-p2mr.js';
import { Slip27PaymentAccount } from '@sidhujag/sysweb3-keyring/cjs/payment-slip27.js';
import {
  paymentSuccessorScript,
  type PaymentSuccessorSeed,
} from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { INetworkType } from '@sidhujag/sysweb3-network';
import { utils as syscoinUtils } from 'syscoinjs-lib';

import { SENTRY_NETWORKS } from '../shared/sentryNetworks';

import {
  regtestShrincsPaymentInWorker,
  verifyRegtestShrincsInWorker,
} from './regtestShrincsPayment';
import {
  availableUtxoReplacementKinds,
  prepareUtxoReplacement,
} from './utxoReplacement';
import { utxoSubmissionUrl, type UtxoSignedScope } from './utxoSignedBinding';
import type { Transaction } from 'bitcoinjs-lib';

const { bitcoinjs } = syscoinUtils;
const guard = () => undefined;
const network = {
  kind: INetworkType.Syscoin,
  chainId: 5700,
  slip44: 1,
  label: 'testnet',
  currency: 'tsys',
  url: 'https://offline.invalid',
};
const genesisHash = SENTRY_NETWORKS.testnet.genesisHash;
const status = {
  chain: 'test',
  blocks: 100,
  p2mr: {
    genesisHash,
    nextBlockHeight: 101,
    preparationActive: true,
    shrincsPaymentActive: true,
    paymentSignatureSuite: 'shrincs-sha256-v1',
  },
};
const ports = {
  readPublicShrincsPaymentStatus: async () => status,
  deriveRegtestShrincsPaymentPublicKey: async (key: string) =>
    (await regtestShrincsPaymentInWorker(key)).publicKey,
  signRegtestShrincsPayment: async (key: string, digest: string) =>
    (await regtestShrincsPaymentInWorker(key, digest)).signature!,
  verifyRegtestShrincsPayment: verifyRegtestShrincsInWorker,
};

async function fixture(source: 'window' | 'successor' | 'refund' = 'window') {
  const account = Slip27PaymentAccount.fromMnemonic(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    1,
    0
  );
  const page = await derivePaymentWindow(
    account,
    network,
    { receiveStart: 0, changeStart: 0, count: 1 },
    ports,
    guard
  );
  const scope: UtxoSignedScope = {
    account: {
      id: 0,
      type: 'HDAccount',
      xpub: page.descriptor,
      address: page.receive[0].address,
    },
    network: { ...network, kind: 'syscoin', genesisHash },
    profileId: '0x' + '23'.repeat(32),
  };
  const derive = (seed: PaymentSuccessorSeed) =>
    derivePaymentSuccessor(account, network, seed, ports, guard);
  const origin = new bitcoinjs.Transaction();
  origin.version = 2;
  origin.addInput(Buffer.alloc(32, 8), 0);
  const fundingNonce = '73'.repeat(16);
  const fundingChild = await derive({
    genesis: genesisHash,
    anchorTxid: '08'.repeat(32),
    anchorVout: 0,
    changeVout: 1,
    nonce: fundingNonce,
  });
  origin.addOutput(
    Buffer.from('5220' + page.receive[0].root, 'hex'),
    BigInt(500000)
  );
  origin.addOutput(Buffer.from(fundingChild.script, 'hex'), BigInt(500000));
  origin.addOutput(paymentSuccessorScript(1, fundingNonce), BigInt(0));
  const parent = source === 'refund' ? new bitcoinjs.Transaction() : origin;
  if (source === 'refund') {
    parent.version = 2;
    parent.addInput(Buffer.alloc(32, 99), 3);
    parent.addOutput(Buffer.from(fundingChild.script, 'hex'), BigInt(500000));
  }
  const fundingVout = source === 'successor' ? 1 : 0;
  const getOrigin =
    source === 'refund'
      ? async (txid: string, vout: number) =>
          txid === parent.getId() && vout === fundingVout
            ? { hex: origin.toHex(), vout: 1 }
            : undefined
      : undefined;
  const nonce = '32'.repeat(16);
  const original = new bitcoinjs.Transaction();
  original.version = 2;
  original.locktime = 65;
  original.addInput(parent.getHash(), fundingVout, 0xfffffffd);
  original.addOutput(
    Buffer.from('0014' + '11'.repeat(20), 'hex'),
    BigInt(200000)
  );
  const change = await derive({
    genesis: genesisHash,
    anchorTxid: parent.getId(),
    anchorVout: fundingVout,
    changeVout: 1,
    nonce,
  });
  original.addOutput(Buffer.from(change.script, 'hex'), BigInt(298000));
  original.addOutput(paymentSuccessorScript(1, nonce), BigInt(0));
  const predecessorFor = (tx: Transaction, feeSatoshis: string) => ({
    txid: tx.getId(),
    rawTransaction: tx.toHex(),
    feeSatoshis,
    virtualSize: tx.virtualSize(),
    owner: { ...scope.network, account: scope.account },
    url: utxoSubmissionUrl(network.url),
    operation: 'wallet' as const,
    outpoints: [parent.getId() + ':' + fundingVout],
  });
  const prior = new bitcoinjs.Psbt();
  prior.setVersion(original.version);
  prior.setLocktime(original.locktime);
  prior.addInput({
    hash: parent.getHash(),
    index: fundingVout,
    sequence: 0xfffffffd,
    witnessUtxo: parent.outs[fundingVout],
    nonWitnessUtxo: parent.toBuffer(),
  });
  for (const output of original.outs) prior.addOutput(output);
  const priorCompact =
    source === 'successor'
      ? {
          reserve: async () => 0 as const,
          signReserved: async (key: string, digest: string, expected: string) =>
            (
              await regtestShrincsPaymentInWorker(
                key,
                digest,
                undefined,
                0,
                expected
              )
            ).signature!,
        }
      : undefined;
  const previousSigned = await signPaymentWindowPsbt(
    prior,
    account,
    page.descriptor,
    network,
    ports,
    guard,
    undefined,
    undefined,
    [],
    priorCompact,
    getOrigin
  );
  original.setWitness(0, previousSigned.extractTransaction().ins[0]!.witness);
  expect(original.ins[0].witness[0].length).toBe(
    source === 'successor' ? 548 : 5777
  );
  let counter = 100;
  const payment = {
    derivePaymentSuccessor: derive,
    freshNonce: () => (counter++).toString(16).padStart(32, '0'),
    ownsFunding: async (hex: string, vout: number) =>
      hex === parent.toHex() && vout === fundingVout,
    readStatus: async () => status,
    verifySignature: verifyRegtestShrincsInWorker,
  };
  const request = {
    scope,
    kind: 'speed-up' as const,
    predecessor: predecessorFor(original, '2000'),
    assertCurrent: guard,
    payment,
    isOwnedAddress: () => false,
    fetchPreviousTransaction: async () => ({ hex: parent.toHex() }),
  };
  const sign = async (data: { assets: string; psbt: string }) => {
    const psbt = PsbtUtils.fromPali(data, network);
    expect(
      Buffer.from(psbt.data.inputs[0]!.nonWitnessUtxo!).toString('hex')
    ).toBe(parent.toHex());
    const signed = await signPaymentWindowPsbt(
      psbt,
      account,
      page.descriptor,
      network,
      ports,
      guard,
      undefined,
      undefined,
      [],
      undefined,
      getOrigin
    );
    return PsbtUtils.toPali(signed);
  };
  return { account, request, original, sign, predecessorFor, change };
}

it('replaces a pending compact payment, repeats the speed-up, then cancels twice using fresh outputs and real stateless witnesses', async () => {
  const { account, request, original, sign, predecessorFor, change } =
    await fixture('successor');
  try {
    let predecessor = request.predecessor;
    const used = new Set([change.script]);
    for (const kind of ['speed-up', 'speed-up', 'cancel', 'cancel'] as const) {
      expect(availableUtxoReplacementKinds(predecessor)).toContain(kind);
      const binding = await prepareUtxoReplacement({
        ...request,
        predecessor,
        kind,
      });
      const { paymentSuccessor, review } = binding;
      expect(paymentSuccessor?.vout).toBe(kind === 'speed-up' ? 1 : 0);
      expect(used.has(paymentSuccessor!.script)).toBe(false);
      used.add(paymentSuccessor!.script);
      const signed = await sign(binding.psbt);
      const { record } = await binding.bindSignedVerified(signed);
      const next = bitcoinjs.Transaction.fromHex(record.rawTransaction);
      expect(next.getId()).toBe(paymentSuccessor!.txid);
      expect(next.locktime).toBe(original.locktime);
      expect(next.ins[0].sequence).toBe(original.ins[0].sequence);
      expect(next.ins[0].witness[0].length).toBe(5777);
      expect(next.outs.length).toBe(kind === 'speed-up' ? 3 : 2);
      expect(next.outs.at(-1).value).toBe(BigInt(0));
      if (kind === 'speed-up') {
        expect(Buffer.from(next.outs[0].script)).toEqual(
          Buffer.from(original.outs[0].script)
        );
        expect(next.outs[0].value).toEqual(original.outs[0].value);
      }
      expect(review.outputs).toHaveLength(kind === 'speed-up' ? 2 : 1);
      expect(BigInt(review.feeSatoshis)).toBeGreaterThanOrEqual(
        BigInt(predecessor.feeSatoshis) + BigInt(record.virtualSize)
      );
      predecessor = predecessorFor(next, review.feeSatoshis);
    }
  } finally {
    account.destroy();
  }
}, 30000);

it('offers only cancellation for an ordinary MAX and refuses it without a current owned funding proof', async () => {
  const { account, request, original, predecessorFor, sign } = await fixture();
  try {
    const max = original.clone();
    max.outs = max.outs.slice(0, 1);
    max.outs[0].value = BigInt(498000);
    const predecessor = predecessorFor(max, '2000');
    expect(availableUtxoReplacementKinds(predecessor)).toEqual(['cancel']);
    await expect(
      prepareUtxoReplacement({ ...request, predecessor })
    ).rejects.toThrow(/No verified change/);
    await expect(
      prepareUtxoReplacement({
        ...request,
        predecessor,
        kind: 'cancel',
        payment: { ...request.payment, ownsFunding: async () => false },
      })
    ).rejects.toThrow(/funding address/);
    const cancel = await prepareUtxoReplacement({
      ...request,
      predecessor,
      kind: 'cancel',
    });
    expect(cancel.paymentSuccessor?.vout).toBe(0);
    await expect(
      cancel.bindSignedVerified(await sign(cancel.psbt))
    ).resolves.toMatchObject({
      record: { txid: cancel.paymentSuccessor!.txid },
    });
  } finally {
    account.destroy();
  }
});

it('checks the old change, fresh nonce, current suite, exact fee, and signature bytes before admitting a replacement', async () => {
  const { account, request, original, sign, predecessorFor } = await fixture();
  try {
    const mutated = original.clone();
    mutated.outs[1].script = Buffer.from('5220' + '76'.repeat(32), 'hex');
    await expect(
      prepareUtxoReplacement({
        ...request,
        predecessor: predecessorFor(mutated, '2000'),
      })
    ).rejects.toThrow(/original change/);
    await expect(
      prepareUtxoReplacement({
        ...request,
        payment: { ...request.payment, freshNonce: () => '32'.repeat(16) },
      })
    ).rejects.toThrow(/new change nonce/);
    await expect(
      prepareUtxoReplacement({
        ...request,
        payment: { ...request.payment, readStatus: async () => ({}) },
      })
    ).rejects.toThrow();
    await expect(
      prepareUtxoReplacement({ ...request, feeSatoshis: '2001' })
    ).rejects.toThrow(/minimum relay/);
    const binding = await prepareUtxoReplacement(request);
    const signed = await sign(binding.psbt);
    expect(() => binding.bindSigned(signed)).toThrow(/witness verification/);
    const psbt = PsbtUtils.fromPali(signed, network);
    const bad = Buffer.from(psbt.data.inputs[0].finalScriptWitness!);
    // Preserve framing, prefix and length; change a byte inside the actual SHRINCS signature.
    bad[20] ^= 1;
    psbt.data.inputs[0].finalScriptWitness = bad;
    await expect(
      binding.bindSignedVerified(PsbtUtils.toPali(psbt))
    ).rejects.toThrow();
    await expect(binding.bindSignedVerified(signed)).resolves.toBeDefined();
  } finally {
    account.destroy();
  }
});

it('replaces a payment funded by a separate unmarked refund to a previously derived change script', async () => {
  const { account, request, sign } = await fixture('refund');
  try {
    const binding = await prepareUtxoReplacement(request);
    const { record } = await binding.bindSignedVerified(
      await sign(binding.psbt)
    );
    const signed = bitcoinjs.Transaction.fromHex(record.rawTransaction);
    expect(signed.ins[0].witness[0].length).toBe(5777);
    expect(record.review.outpoints).toEqual(request.predecessor.outpoints);
  } finally {
    account.destroy();
  }
});

it('preserves the recipient and drops marked change only for an explicit exact fee, and rejects unmarked extra outputs', async () => {
  const { account, request, original, predecessorFor, sign } = await fixture();
  try {
    const unmarked = original.clone();
    unmarked.outs.pop();
    expect(
      availableUtxoReplacementKinds(predecessorFor(unmarked, '2000'))
    ).toEqual([]);
    const malformed = original.clone();
    malformed.outs[2]!.script = paymentSuccessorScript(0, '32'.repeat(16));
    expect(
      availableUtxoReplacementKinds(predecessorFor(malformed, '2000'))
    ).toEqual([]);
    const binding = await prepareUtxoReplacement({
      ...request,
      feeSatoshis: '300000',
    });
    expect(binding.paymentSuccessor).toBeUndefined();
    const { record } = await binding.bindSignedVerified(
      await sign(binding.psbt)
    );
    const tx = bitcoinjs.Transaction.fromHex(record.rawTransaction);
    expect(tx.outs).toHaveLength(1);
    expect(Buffer.from(tx.outs[0].script)).toEqual(
      Buffer.from(original.outs[0].script)
    );
    expect(tx.outs[0].value).toBe(original.outs[0].value);
    expect(record.review.feeSatoshis).toBe('300000');
    expect(record.review.outputs).toHaveLength(1);
  } finally {
    account.destroy();
  }
});
