import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';

import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from './sentryCryptoJobs.ts';
import { instantiateShrincs } from './shrincsProgram.ts';

type PaymentWorker = WebAssembly.Exports & {
  digest_address(): number;
  memory: WebAssembly.Memory;
  public_address(): number;
  run_payment(sign: number, domain: number): number;
  seed_address(): number;
  signature_address(): number;
  verify_owner(length: number): number;
  verify_payment(domain: number): number;
  verify_short(length: number, domain: number): number;
};

export async function loadShrincsWorker() {
  const instance = await instantiateShrincs();
  return instance.exports as PaymentWorker;
}

export async function regtestShrincsPaymentInWorker(
  secretKey: string,
  digest?: string,
  domain?: 'private-zksys',
  reservedSlot?: 0,
  expectedPublicKey?: string
) {
  if (
    !/^[0-9a-f]{96}$/.test(secretKey) ||
    (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) ||
    (reservedSlot === undefined) !== (expectedPublicKey === undefined) ||
    (reservedSlot !== undefined &&
      (reservedSlot !== 0 ||
        !digest ||
        domain !== undefined ||
        !/^[0-9a-f]{96}$/.test(expectedPublicKey!)))
  ) {
    throw new Error('Invalid regtest SHRINCS payment input');
  }
  return runPayment(
    digest === undefined ? 0 : reservedSlot === 0 ? 2 : 1,
    domain === 'private-zksys' ? 1 : 0,
    secretKey,
    digest,
    expectedPublicKey
  );
}

// Only a wallet-reserved single-use Frame slot can select this operation.
// The ordinary private-zkSYS signing API remains stateless.
export async function signGuardianFrameInWorker(
  job: Extract<SentryCryptoJob, { type: 'signGuardianFrame' }>
) {
  if (
    job.type !== 'signGuardianFrame' ||
    job.reservedSlot !== 0 ||
    Object.keys(job).sort().join(',') !==
      'digest,expectedPublicKey,reservedSlot,secretKey,type' ||
    !/^[0-9a-f]{96}$/.test(job.secretKey) ||
    !/^[0-9a-f]{96}$/.test(job.expectedPublicKey) ||
    !/^[0-9a-f]{64}$/.test(job.digest)
  )
    throw new Error('Invalid Guardian reservation');
  return runPayment(4, 1, job.secretKey, job.digest, job.expectedPublicKey);
}

async function runPayment(
  operation: 0 | 1 | 2 | 4,
  domain: 0 | 1,
  secretKey: string,
  digest?: string,
  expectedPublicKey?: string
) {
  const wasm = await loadShrincsWorker();
  const seed = hexToBytes(secretKey);
  try {
    const input = new Uint8Array(wasm.memory.buffer);
    input.set(seed, wasm.seed_address());
    if (expectedPublicKey)
      input.set(hexToBytes(expectedPublicKey), wasm.public_address());
    if (digest !== undefined)
      input.set(hexToBytes(digest), wasm.digest_address());
    if (wasm.run_payment(operation, domain) !== 1) {
      throw new Error('Regtest SHRINCS payment operation failed');
    }
    // Key generation or signing can grow WASM memory, invalidating the input view.
    const output = new Uint8Array(wasm.memory.buffer);
    const publicKey = bytesToHex(
      output.subarray(wasm.public_address(), wasm.public_address() + 48)
    );
    if (digest === undefined) return { publicKey };
    const start = wasm.signature_address();
    return {
      publicKey,
      signature: bytesToHex(
        output.subarray(start, start + (expectedPublicKey ? 548 : 5777))
      ),
    };
  } finally {
    seed.fill(0);
    new Uint8Array(wasm.memory.buffer).fill(0);
  }
}

// A saved withdrawal must still authorize this digest under Core's cold role.
export async function verifyStatelessColdSignature({
  publicKey,
  digest,
  signature,
}: Extract<SentryCryptoJob, { type: 'verifyColdCollateral' }>) {
  if (
    !/^[0-9a-f]{96}$/.test(publicKey) ||
    !/^[0-9a-f]{64}$/.test(digest) ||
    !/^ff[0-9a-f]{11552}$/.test(signature)
  )
    return false;
  const wasm = await loadShrincsWorker();
  const memory = new Uint8Array(wasm.memory.buffer);
  memory.set(hexToBytes(publicKey), wasm.public_address());
  memory.set(hexToBytes(digest), wasm.digest_address());
  memory.set(hexToBytes(signature), wasm.signature_address());
  return wasm.verify_payment(4) === 1;
}

export async function verifyRegtestShrincsInWorker(
  publicKey: string,
  digest: string,
  signature: string,
  domain?: 'private-zksys'
) {
  if (
    !/^[0-9a-f]{96}$/.test(publicKey) ||
    !/^[0-9a-f]{64}$/.test(digest) ||
    !(
      /^ff[0-9a-f]{11552}$/.test(signature) ||
      ([1096, 1128, 1160].includes(signature.length) &&
        /^[0-9a-f]+$/.test(signature))
    )
  )
    return false;
  const wasm = await loadShrincsWorker();
  const memory = new Uint8Array(wasm.memory.buffer);
  memory.set(hexToBytes(publicKey), wasm.public_address());
  memory.set(hexToBytes(digest), wasm.digest_address());
  memory.set(hexToBytes(signature), wasm.signature_address());
  return signature.length !== 11554
    ? wasm.verify_short(
        signature.length / 2,
        domain === 'private-zksys' ? 1 : 0
      ) === 1
    : wasm.verify_payment(domain === 'private-zksys' ? 1 : 0) === 1;
}

// Guardian stays inside the background worker without also preloading the
// unrelated Sentry authorities or the older P2MR signer into that worker.
export async function runShrincsPaymentJob<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
): Promise<T> {
  assertSynchronousEvmFeeGuard(assertCurrent);
  try {
    if (job.type === 'verifyRegtestShrincsPayment') {
      return {
        verified: await verifyRegtestShrincsInWorker(
          job.publicKey,
          job.digest,
          job.signature,
          job.domain
        ),
      } as T;
    }
    if (job.type === 'deriveFourShrincsPaymentKeys') {
      if (!/^[0-9a-f]{384}$/.test(job.secretKey)) throw new Error();
      let publicKey = '';
      for (let start = 0; start < 384; start += 96) {
        assertSynchronousEvmFeeGuard(assertCurrent);
        const key = await regtestShrincsPaymentInWorker(
          job.secretKey.slice(start, start + 96)
        );
        publicKey += key.publicKey;
      }
      return { publicKey } as T;
    }
    if (job.type === 'deriveRegtestShrincsPayment') {
      const { publicKey } = await regtestShrincsPaymentInWorker(
        job.secretKey,
        undefined,
        job.domain
      );
      return { publicKey } as T;
    }
    if (
      job.type === 'signRegtestShrincsPayment' ||
      job.type === 'signGuardianFrame'
    ) {
      const { signature } =
        job.type === 'signGuardianFrame'
          ? await signGuardianFrameInWorker(job)
          : await regtestShrincsPaymentInWorker(
              job.secretKey,
              job.digest,
              job.domain,
              job.reservedSlot,
              job.expectedPublicKey
            );
      if (!signature) throw new Error('Regtest payment signing failed');
      return { signature } as T;
    }
    throw new Error();
  } catch {
    throw new Error('Sentry key validation or authorization failed');
  } finally {
    assertSynchronousEvmFeeGuard(assertCurrent);
  }
}
