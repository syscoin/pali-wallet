import {
  paymentSuccessorScript,
  readPaymentSuccessor,
  type PaymentSuccessorSeed,
} from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import {
  readShrincsPaymentReleaseProfile,
  sentryP2MRAddress,
  shrincsReleasePaymentOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';
import { utils as syscoinUtils } from 'syscoinjs-lib';
import { coinSelect } from 'syscointx-js';

import { assertUtxoSoftwareSpend } from '../shared/utxoSoftwareCustody.ts';
import {
  attachVerifiedP2MRParents,
  isP2MRScript,
} from '../utils/p2mrPaymentPsbt.ts';
import { assertPsbtWorkBudget } from '../utils/psbtWorkBudget.ts';

import type { UtxoReplacementKind } from './utxoReplacement.ts';
import {
  createUtxoTransactionBinding,
  type UtxoSignedBindingRecord,
  type UtxoSignedScope,
} from './utxoSignedBinding.ts';
import type { Psbt, Transaction } from 'bitcoinjs-lib';

export type UtxoPaymentReplacementPort = Readonly<{
  derivePaymentSuccessor(
    seed: PaymentSuccessorSeed
  ): Promise<{ address: string; publicKey: string; script: string }>;
  freshNonce(): string;
  ownsFunding(parentHex: string, vout: number): Promise<boolean>;
  readStatus(): Promise<unknown>;
  verifySignature(
    publicKey: string,
    digest: string,
    signature: string
  ): Promise<boolean>;
}>;

type PsbtData = Readonly<{ assets: string; psbt: string }>;
const { bitcoinjs } = syscoinUtils;
const unsupported = () =>
  new Error('This transaction is unsupported for wallet replacement.');
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const isRecipient = ({ script, value }: Transaction['outs'][number]) => {
  if (value <= BigInt(0) || !script.length) return false;
  if (script[0]! >= 0x52 && script[0]! <= 0x60) return isP2MRScript(script);
  // Only ordinary address payments are eligible. Additional data and allocation scripts are excluded.
  try {
    bitcoinjs.address.fromOutputScript(script);
    return true;
  } catch {
    return false;
  }
};

/** An ordinary single-recipient sweep, a marked payment, or a prior marked cancellation. */
export function paymentReplacementSeed(tx: Transaction, genesis: string) {
  if (tx.outs.length === 1 && isRecipient(tx.outs[0]!)) return undefined;
  if (tx.outs.length !== 2 && tx.outs.length !== 3) throw unsupported();
  const vout = tx.outs.length - 2;
  const seed = readPaymentSuccessor(tx, { txid: tx.getId(), vout }, genesis);
  if (!seed || !isRecipient(tx.outs[0]!)) throw unsupported();
  return seed;
}

export async function preparePaymentReplacement({
  scope,
  kind,
  original,
  psbt,
  previousTransactions,
  funding,
  inputsValue,
  previousFee,
  previousSize,
  feeSatoshis,
  feeRateSatoshisPerVbyte,
  payment,
  check,
  addressFromScript,
  minimumFee,
  maxFeeRate,
  url,
}: {
  addressFromScript: (script: Uint8Array) => string;
  check: () => void;
  feeRateSatoshisPerVbyte?: string;
  feeSatoshis?: string;
  funding: Transaction['outs'];
  inputsValue: bigint;
  kind: UtxoReplacementKind;
  maxFeeRate: bigint;
  minimumFee: (fee: bigint, previousVbytes: bigint, size: bigint) => bigint;
  original: Transaction;
  payment: UtxoPaymentReplacementPort;
  previousFee: bigint;
  previousSize: bigint;
  previousTransactions: Transaction[];
  psbt: Psbt;
  scope: UtxoSignedScope;
  url: string;
}) {
  const { network } = scope;
  const old = paymentReplacementSeed(original, network.genesisHash);
  if (kind === 'speed-up' && old?.changeVout !== 1)
    throw new Error('No verified change is available to fund the higher fee.');
  const profile = readShrincsPaymentReleaseProfile(
    network.chainId,
    await payment.readStatus()
  );
  check();
  if (!profile || profile.genesisHash !== network.genesisHash)
    throw unsupported();
  const status = {
    chain: network.chainId === 57 ? 'main' : 'test',
    blocks: profile.nextBlockHeight - 1,
    p2mr: {
      genesisHash: profile.genesisHash,
      nextBlockHeight: profile.nextBlockHeight,
      preparationActive: true,
      shrincsPaymentActive: true,
      paymentSignatureSuite: 'shrincs-sha256-v1',
    },
  };
  const derive = async (seed: PaymentSuccessorSeed) => {
    const child = await payment.derivePaymentSuccessor(seed);
    check();
    const opening = shrincsReleasePaymentOpening(
      network.chainId,
      status,
      child.publicKey
    );
    if (
      child.script !== opening.scriptPubKey ||
      child.address !== opening.address
    )
      throw unsupported();
    return Object.freeze({ ...child, opening });
  };
  const previousChange = old && (await derive(old));
  if (
    old &&
    previousChange?.script !== hex(original.outs[old.changeVout]!.script)
  )
    throw new Error(
      'The original change could not be verified as wallet-owned.'
    );
  for (const [i, parent] of previousTransactions.entries()) {
    const input = original.ins[i]!;
    if ((await payment.ownsFunding(parent.toHex(), input.index)) !== true)
      throw new Error(
        'The funding address could not be verified as wallet-owned.'
      );
    check();
    psbt.updateInput(i, { witnessUtxo: funding[i]! });
  }
  attachVerifiedP2MRParents(psbt, previousTransactions);
  const recipient = kind === 'speed-up' ? original.outs[0]! : undefined;
  if (recipient) {
    if (!isP2MRScript(recipient.script))
      assertUtxoSoftwareSpend(network, [recipient.script]);
    psbt.addOutput(recipient);
  }
  const available = inputsValue - (recipient?.value ?? BigInt(0));
  const vout = recipient ? 1 : 0;
  const includeChange =
    !recipient ||
    feeSatoshis === undefined ||
    BigInt(feeSatoshis) !== available;
  const anchor = original.ins[0]!;
  const nonce = includeChange ? payment.freshNonce() : undefined;
  if (nonce !== undefined && old?.nonce === nonce)
    throw new Error('The replacement needs a new change nonce.');
  const marker =
    nonce === undefined ? undefined : paymentSuccessorScript(vout, nonce);
  const child =
    nonce === undefined
      ? undefined
      : await derive({
          genesis: network.genesisHash,
          anchorTxid: hex(Buffer.from(anchor.hash).reverse()),
          anchorVout: anchor.index,
          changeVout: vout,
          nonce,
        });
  if (includeChange && (!child || !marker)) throw unsupported();
  if (
    child &&
    [...original.outs, ...funding].some(
      ({ script }) => hex(script) === child.script
    )
  )
    throw unsupported();
  const estimate = bitcoinjs.Transaction.fromBuffer(
    psbt.data.globalMap.unsignedTx.toBuffer()
  );
  if (child && marker) {
    estimate.addOutput(Buffer.from(child.script, 'hex'), BigInt(0));
    estimate.addOutput(marker, BigInt(0));
  }
  // Stateless SHRINCS is fixed-width. The canonical payment opening fixes both script-path items.
  const opening = child?.opening ?? previousChange?.opening;
  if (!opening) throw unsupported();
  const witness = [
    Buffer.alloc(5777),
    Buffer.alloc(48),
    Buffer.from(opening.leafScript, 'hex'),
    Buffer.from(opening.controlBlock, 'hex'),
  ];
  for (let i = 0; i < estimate.ins.length; i++) estimate.setWitness(i, witness);
  const size = BigInt(estimate.virtualSize());
  const minimum = minimumFee(previousFee, previousSize, size);
  const rateFee = BigInt(feeRateSatoshisPerVbyte ?? '0') * size;
  const fee =
    feeSatoshis === undefined
      ? rateFee > minimum
        ? rateFee
        : minimum
      : BigInt(feeSatoshis);
  if (fee < minimum)
    throw new Error(
      'The replacement fee does not meet the minimum relay fee and fee rate increase.'
    );
  if (fee >= maxFeeRate * size)
    throw new Error('The replacement fee exceeds the wallet safety limit.');
  if (child && marker) {
    const script = Buffer.from(child.script, 'hex');
    if (
      available - fee <
      BigInt(
        coinSelect.utils.dustThreshold({ scriptPubKey: script }).toString()
      )
    )
      throw new Error(
        'The replacement fee leaves insufficient funds for a non-dust output.'
      );
    psbt.addOutput({ script, value: available - fee });
    psbt.addOutput({ script: marker, value: BigInt(0) });
  }
  const quote = Object.freeze(PsbtUtils.toPali(psbt));
  assertPsbtWorkBudget(quote);
  const binding = createUtxoTransactionBinding(psbt, fee.toString(), check);
  const unsigned: Transaction = bitcoinjs.Transaction.fromBuffer(
    psbt.data.globalMap.unsignedTx.toBuffer()
  );
  const paymentSuccessor =
    child &&
    Object.freeze({
      genesisHash: network.genesisHash,
      publicKey: child.publicKey,
      script: child.script,
      txid: unsigned.getId(),
      vout,
    });
  const outputs = Object.freeze(
    unsigned.outs.slice(0, child ? -1 : undefined).map(({ script, value }) =>
      Object.freeze({
        address: isP2MRScript(script)
          ? sentryP2MRAddress(hex(script.subarray(2)), profile.hrp)
          : addressFromScript(script),
        amountSatoshis: value.toString(),
      })
    )
  );
  const review = Object.freeze({
    feeSatoshis: fee.toString(),
    minimumFeeSatoshis: minimum.toString(),
    previousFeeSatoshis: previousFee.toString(),
    outpoints: binding.outpoints,
    outputs,
    recipient: outputs[0]!,
  });
  check();
  return Object.freeze({
    kind,
    psbt: quote,
    review,
    paymentSuccessor,
    bindSigned(): never {
      throw new Error(
        'The signed SHRINCS replacement requires witness verification.'
      );
    },
    async bindSignedVerified(signed: PsbtData) {
      check();
      assertPsbtWorkBudget(signed);
      const transaction = binding.bindSigned(
        PsbtUtils.fromPali(signed, network)
      );
      const signedTx = bitcoinjs.Transaction.fromHex(
        transaction.rawTransaction
      );
      if (BigInt(transaction.virtualSize) !== size) throw unsupported();
      const scripts = funding.map((output) => output.script);
      const values = funding.map((output) => output.value);
      for (const [index, input] of signedTx.ins.entries()) {
        const [signature, key, leafScript, controlBlock] = input.witness;
        if (
          input.script.length ||
          input.witness.length !== 4 ||
          signature?.length !== 5777 ||
          signature[0] !== 255 ||
          key?.length !== 48 ||
          !leafScript ||
          !controlBlock
        )
          throw unsupported();
        const publicKey = hex(key);
        const actual = shrincsReleasePaymentOpening(
          network.chainId,
          status,
          publicKey
        );
        if (
          actual.scriptPubKey !== hex(scripts[index]!) ||
          actual.leafScript !== hex(leafScript) ||
          actual.controlBlock !== hex(controlBlock)
        )
          throw unsupported();
        const digest = signedTx.hashForWitnessV1(
          index,
          scripts,
          values,
          bitcoinjs.Transaction.SIGHASH_DEFAULT,
          Buffer.from(actual.leafHash, 'hex')
        );
        if (
          (await payment.verifySignature(
            publicKey,
            hex(digest),
            hex(signature)
          )) !== true
        )
          throw unsupported();
        check();
      }
      const record: UtxoSignedBindingRecord = Object.freeze({
        scope,
        review,
        rawTransaction: transaction.rawTransaction,
        txid: transaction.txid,
        virtualSize: transaction.virtualSize,
        url,
      });
      return Object.freeze({ record });
    },
  });
}
