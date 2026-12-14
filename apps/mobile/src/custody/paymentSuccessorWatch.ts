import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { Transaction } from 'bitcoinjs-lib';
import { sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';

import type {
  UtxoCompactOutput,
  UtxoCompactStore,
} from '../../../../source/wallet/utxoCompactSuccessor.ts';
import type { createOwnedUtxoBlockbookRead } from '../../../../source/wallet/utxoBlockbookReads.ts';
import type { VerifiedCompactOutput } from '../../../../source/wallet/utxoCompactDiscovery.ts';

type Guard = () => void;

/** Public ownership proofs learned while the selected wallet could actually derive the key. */
export function paymentSuccessorWatch(
  store: UtxoCompactStore,
  genesis: string,
  descriptor: string,
  hrp: string,
  purpose: 'wallet' | 'notifications' = 'wallet'
) {
  const account = bytesToHex(sha256(utf8ToBytes(genesis + '/' + descriptor)));
  const row = (txid: string, vout: number) =>
    bytesToHex(sha256(utf8ToBytes(account + '/' + txid + '/' + vout)));
  async function persist(
    txid: string,
    vout: number,
    value: string,
    guard: Guard
  ) {
    guard();
    try {
      await store.update(row(txid, vout), (old) => {
        guard();
        if (old !== undefined) return undefined;
        return value;
      });
    } catch {
      // A verified Send can continue without a local watch cache. Its marker remains recoverable.
      guard();
    }
  }
  return {
    async addresses(
      owned: ReturnType<typeof createOwnedUtxoBlockbookRead>,
      pages: readonly string[] | undefined,
      guard: Guard
    ) {
      for (const page of pages ?? []) owned.authorizeP2MRWatchPage(page);
      await owned.discoverCompactOutputs(
        (hex, vout) => this.lookup(hex, vout, guard),
        guard
      );
      guard();
      return owned.paymentSuccessorAddresses({ allowPartial: purpose === 'notifications' });
    },
    track(discover: ReturnType<typeof createOwnedUtxoBlockbookRead>['discoverCompactOutputs']) {
      return (
        derive: Parameters<typeof discover>[0],
        guard: Guard = () => {}
      ) =>
        discover(async (hex, vout) => {
          const output = await derive(hex, vout);
          guard();
          if (output) await this.remember(output, guard);
          else if (output === undefined) {
            const txid = Transaction.fromHex(hex).getId();
            await persist(txid, vout, 'unowned', guard);
          }
          return output;
        }, guard);
    },
    async remember(output: UtxoCompactOutput, guard: Guard) {
      guard();
      // A refund uses its original marker proof and never becomes a marker itself.
      if ('origin' in output && output.origin) return;
      if (
        output.genesisHash !== genesis ||
        !/^[a-f0-9]{64}$/.test(output.txid) ||
        !/^[a-f0-9]{96}$/.test(output.publicKey) ||
        !/^5220[a-f0-9]{64}$/.test(output.script) ||
        !Number.isSafeInteger(output.vout) ||
        output.vout < 0
      )
        throw Error('Invalid public change output');
      const value = output.publicKey + ':' + output.script;
      await persist(output.txid, output.vout, value, guard);
      guard();
    },
    async lookup(
      hex: string,
      vout: number,
      guard: Guard
    ): Promise<VerifiedCompactOutput | undefined | null> {
      guard();
      const tx = Transaction.fromHex(hex);
      const txid = tx.getId();
      let value: unknown;
      try {
        await store.update(row(txid, vout), (old) => {
          guard();
          value = old;
          return undefined;
        });
      } catch (error) {
        guard();
        if (purpose === 'notifications') return null;
        throw error;
      }
      guard();
      if (value === 'unowned') return;
      if (value === undefined) {
        if (purpose === 'notifications') return null;
        throw Error('Refresh SYS change history to verify this output.');
      }
      if (
        typeof value !== 'string' ||
        !/^[a-f0-9]{96}:5220[a-f0-9]{64}$/.test(value)
      )
        throw Error('Invalid public change record');
      const [publicKey, script] = value.split(':') as [string, string];
      const out = tx.outs[vout];
      if (!out || bytesToHex(out.script) !== script || out.value <= BigInt(0))
        throw Error('Public change output mismatch');
      return {
        genesisHash: genesis,
        publicKey,
        script,
        txid,
        vout,
        value: out.value.toString(),
        address: sentryP2MRAddress(script.slice(4), hrp),
      };
    },
  };
}

export type PaymentSuccessorWatch = ReturnType<typeof paymentSuccessorWatch>;
