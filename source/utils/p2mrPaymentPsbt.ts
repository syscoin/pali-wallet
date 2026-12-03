import type { Psbt, Transaction } from 'bitcoinjs-lib';
import { PSBT_WORK_LIMITS } from './psbtWorkBudget.ts';
import { payloadBudgetError } from './requestPayloadBudget.ts';

export const isP2MRScript = (script: Uint8Array) =>
  script.length === 34 && script[0] === 0x52 && script[1] === 0x20;

export function attachVerifiedP2MRParents(
  psbt: Psbt,
  verifiedParents: readonly Transaction[] | undefined
) {
  // A BIP341 P2MR signature commits to the values and scripts of every
  // input. Carry the parents already verified above into the signer, which
  // must not trust a witnessUtxo supplied by an untrusted PSBT alone.
  if (!verifiedParents || verifiedParents.length !== psbt.data.inputs.length)
    throw new Error('Missing verified P2MR payment prevouts');
  for (const [index, input] of psbt.data.inputs.entries()) {
    if (input.nonWitnessUtxo) continue;
    const parent = verifiedParents[index]!.clone();
    parent.ins.forEach((txInput) => {
      txInput.witness = [];
    });
    psbt.updateInput(index, { nonWitnessUtxo: parent.toBuffer() });
    if (psbt.toBuffer().length > PSBT_WORK_LIMITS.bytes)
      throw payloadBudgetError('maximum 512 KiB decoded PSBT');
  }
}
