import { readPaymentSuccessor } from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { utils as syscoinUtils } from 'syscoinjs-lib';

import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads.ts';
import type { VerifiedCompactOutput } from './utxoCompactDiscovery.ts';
import type { UtxoPaymentReplacementPort } from './utxoReplacement.ts';

type Read = ReturnType<typeof createOwnedUtxoBlockbookRead>;

export function walletPaymentReplacement(
  read: Read,
  genesis: string,
  derive: UtxoPaymentReplacementPort['derivePaymentSuccessor'],
  refreshOrigins: () => Promise<unknown>,
  execute: RunSentryCrypto | undefined,
  check: () => void
) {
  const inputs: VerifiedCompactOutput[] = [];
  let refreshed = false;
  const port: UtxoPaymentReplacementPort = {
    derivePaymentSuccessor: derive,
    freshNonce: () =>
      Buffer.from(
        globalThis.crypto.getRandomValues(new Uint8Array(16))
      ).toString('hex'),
    readStatus: () => read.getPublicShrincsPaymentStatus(genesis),
    async verifySignature(publicKey, digest, signature) {
      check();
      if (!execute) throw Error('SYS payment verification is unavailable');
      const result = await execute<{ verified: boolean }>(
        {
          type: 'verifyRegtestShrincsPayment',
          publicKey,
          digest,
          signature,
        },
        check
      );
      check();
      return result.verified === true;
    },
    async ownsFunding(hex, vout) {
      const tx = syscoinUtils.bitcoinjs.Transaction.fromHex(hex);
      const txid = tx.getId(),
        out = tx.outs[vout];
      if (!out) return false;
      if (read.ownsPaymentWindowScript(out.script)) return true;
      const script = Buffer.from(out.script).toString('hex');
      let seed = readPaymentSuccessor(tx, { txid, vout }, genesis);
      let origin: VerifiedCompactOutput['origin'];
      if (!seed) {
        // A later refund can pay an old change script without repeating its marker.
        let proof = await read.paymentOriginForScript(script);
        if (!proof && !refreshed) {
          refreshed = true;
          await refreshOrigins();
          proof = await read.paymentOriginForScript(script);
        }
        read.assertCurrent();
        if (!proof) return false;
        const parent = syscoinUtils.bitcoinjs.Transaction.fromHex(proof.hex);
        origin = { txid: parent.getId(), vout: proof.vout };
        seed = readPaymentSuccessor(parent, origin, genesis);
      }
      if (!seed) return false;
      const child = await derive(seed);
      read.assertCurrent();
      if (child.script !== script || out.value <= BigInt(0)) return false;
      inputs.push(
        Object.freeze({
          ...child,
          genesisHash: genesis,
          txid,
          vout,
          value: out.value.toString(),
          ...(origin && { origin }),
        })
      );
      return true;
    },
  };
  return { port, inputs };
}
