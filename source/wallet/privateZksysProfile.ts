import { hkdf } from '@noble/hashes/hkdf';
import { sha256 as sha } from '@noble/hashes/sha256';
import {
  computeHmac,
  concat,
  getBytes,
  hexlify,
  scrypt,
  sha256,
  toUtf8Bytes,
} from 'ethers';

import {
  ownerCommitment,
  ordinaryPaymentGasLimit,
  signingHash,
  encodeSignedPayment,
} from '../../scripts/shrincs-dev/payment-frame.mjs';
import { checkPrivateReceipt } from '../../scripts/shrincs-dev/payment-receipt.mjs';
import { boundedStreamResponseText } from '../shared/boundedHttp.ts';

import { frameJournalCipher } from './frameJournalCipher.ts';
import { checkedGuardianJob, guardianCustody } from './guardianCustody.mjs';
import { guardianRolePath } from './guardianRole.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';
import type { GuardianKey, PrivateFrameSlots } from './privateFrameSlots';
import type { FrameSignerOptions } from './privateFreshCapability';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

const profile = 'shrincs-private-v1',
  chain = PRIVATE_FRAME_CHAIN_ID;
const address = /^0x[0-9a-f]{40}$/,
  word = /^0x[0-9a-f]{64}$/;
const decimal = /^(0|[1-9][0-9]{0,77})$/;
const uint = (value: unknown) =>
  typeof value === 'string' &&
  decimal.test(value) &&
  BigInt(value) < BigInt(1) << BigInt(256);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
type Fresh = import('./privateFreshClient').RetainedPrivateSigner;
export type PrivateNativePost = (
  port: number,
  nonce: string,
  auth: string,
  body: string
) => Promise<{ auth: string; raw: string }>;
export type PrivateWalletHost = {
  createFresh?: (
    password: string,
    options?: FrameSignerOptions
  ) => Promise<Fresh>;
  crypto: Crypto;
  current: () => void;
  fetch: typeof fetch;
  frameSlots?: PrivateFrameSlots;
  nativePost?: PrivateNativePost;
  run: RunSentryCrypto;
  signal?: AbortSignal;
};
const fields = [
  'balance',
  'chain_id',
  'guest_sha256',
  'native_sha256',
  'network_salt',
  'profile',
  'sender',
];
const random = (host: PrivateWalletHost, length: number) =>
  host.crypto.getRandomValues(new Uint8Array(length));
async function unlockPortableProfile(
  host: PrivateWalletHost,
  password: string,
  backup: string
) {
  const pass = toUtf8Bytes(password);
  check(
    pass.length >= 16 && pass.length <= 4096,
    'Use a password of at least 16 bytes.'
  );
  const opening = !!backup;
  check(
    !opening || /^[0-9a-f]{216}$/.test(backup),
    'Invalid encrypted wallet.'
  );
  const data = opening ? getBytes('0x' + backup) : undefined;
  const salt = data?.slice(0, 32) ?? random(host, 32),
    iv = data?.slice(32, 44) ?? random(host, 12);
  const keyBytes = getBytes(await scrypt(pass, salt, 16384, 8, 1, 32));
  pass.fill(0);
  const key = await host.crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    'AES-GCM',
    false,
    ['encrypt', 'decrypt']
  );
  keyBytes.fill(0);
  const alg = {
    name: 'AES-GCM',
    iv: iv as BufferSource,
    additionalData: toUtf8Bytes(profile) as BufferSource,
  };
  const root = data
    ? new Uint8Array(await host.crypto.subtle.decrypt(alg, key, data.slice(44)))
    : random(host, 48);
  try {
    if (!opening)
      backup = hexlify(
        concat([
          salt,
          iv,
          new Uint8Array(
            await host.crypto.subtle.encrypt(alg, key, root as BufferSource)
          ),
        ])
      ).slice(2);
    let closed = false;
    const owner = async (
      n: number,
      frame = false,
      path?: { key: string; salt: string }
    ) => {
      host.current();
      check(Number.isSafeInteger(n) && n >= 0, 'Invalid key rotation.');
      const derive = (field: 'owner' | 'salt', len: number) =>
        hkdf(
          sha,
          root,
          profile,
          path
            ? path[field === 'owner' ? 'key' : 'salt']
            : (frame ? 'frame/' : '') + field + '/' + n,
          len
        );
      const seed = derive('owner', 48),
        secretKey = hexlify(seed).slice(2);
      seed.fill(0);
      const { publicKey } = await host.run<{ publicKey: string }>(
        {
          type: 'deriveRegtestShrincsPayment',
          domain: 'private-zksys',
          secretKey,
        },
        host.current
      );
      host.current();
      return {
        sign: async (digest: string) =>
          (
            await host.run<{ signature: string }>(
              {
                type: 'signRegtestShrincsPayment',
                domain: 'private-zksys',
                secretKey,
                digest,
              },
              host.current
            )
          ).signature,
        publicKey: '0x' + publicKey,
        salt: hexlify(derive('salt', 32)),
      };
    };
    const portableKey = ({
      role,
      generation,
      rotation,
    }: Omit<GuardianKey, 'role'> & {
      role: GuardianKey['role'] | 'guardian';
    }) =>
      owner(
        0,
        true,
        guardianRolePath(BigInt(5757), role, generation, rotation)
      );
    const birth = await owner(0);
    const sender =
      '0x' +
      ownerCommitment(chain, BigInt(0), birth.salt, birth.publicKey).slice(-40);
    return {
      backup,
      sender,
      owner: (n: number) => owner(n),
      frameOwner: (n: number) => owner(n, true),
      ...guardianCustody({
        backup,
        slots: undefined,
        active() {
          host.current();
          check(!closed, 'Private signing session ended.');
        },
        opening: portableKey,
        async sign(job: { index: number | null; key: GuardianKey }) {
          check(
            job.index === null,
            'Restored accounts require stateless signing.'
          );
          const review = await checkedGuardianJob(job, portableKey);
          const signingKey = await portableKey(job.key);
          host.current();
          check(!closed, 'Private signing session ended.');
          return '0x' + (await signingKey.sign(review.signingHash.slice(2)));
        },
      }),
      close() {
        closed = true;
        root.fill(0);
      },
    };
  } catch (error) {
    root.fill(0);
    throw error;
  }
}
// The retained signer never exports its root. The same backup and password can
// recover a separate journal key in both modes without consuming a signing leaf.
async function privateFrameCipher(
  host: PrivateWalletHost,
  password: string,
  backup: string
) {
  const domain = 'pali.privateFrameJournal.v1';
  const salt = getBytes(
    sha256(concat([toUtf8Bytes(domain), getBytes('0x' + backup)]))
  );
  const pass = toUtf8Bytes(password);
  try {
    return await frameJournalCipher(
      host,
      domain,
      getBytes(await scrypt(pass, salt, 16384, 8, 1, 32))
    );
  } finally {
    pass.fill(0);
  }
}

export async function unlockPrivateProfile(
  host: PrivateWalletHost,
  password: string,
  backup: string
) {
  let live: Fresh | undefined;
  const retire = () => live?.close();
  try {
    if (
      host.createFresh &&
      (!backup ||
        (await host.frameSlots?.isEnrolled(backup).catch(() => false)))
    ) {
      host.current();
      live = await host.createFresh(password, {
        backup: backup || undefined,
        slots: host.frameSlots,
        current: host.current,
      });
      host.current();
      host.signal?.addEventListener('abort', retire, { once: true });
    }
    const retained = live;
    const account = retained
      ? {
          backup: retained.backup,
          guardianOpening: retained.guardianOpening,
          guardianDevice: retained.guardianDevice,
          owner: (n: number) => retained.owner(n),
          frameOwner: (n: number) => retained.frameOwner(n),
          sender: await retained
            .owner(0)
            .then(
              (birth) =>
                '0x' +
                ownerCommitment(
                  chain,
                  BigInt(0),
                  birth.salt,
                  birth.publicKey
                ).slice(-40)
            ),
          close: () => {
            host.signal?.removeEventListener('abort', retire);
            retained.close();
          },
        }
      : await unlockPortableProfile(host, password, backup);
    let cipher: Awaited<ReturnType<typeof privateFrameCipher>>;
    try {
      cipher = await privateFrameCipher(host, password, account.backup);
      host.current();
    } catch (e) {
      account.close();
      throw e;
    }
    return {
      ...account,
      async noteCanonicalFrameOwner(rotation: number) {
        host.current();
        if (live) await host.frameSlots?.observe(account.backup, rotation);
        host.current();
      },
      sealFrame: cipher.sealFrame,
      openFrame: cipher.openFrame,
      close() {
        cipher.close();
        account.close();
      },
      async reserveFrame(userSalt: string, review: unknown) {
        host.current();
        if (
          !review ||
          typeof review !== 'object' ||
          !('chainId' in review) ||
          review.chainId !== PRIVATE_FRAME_CHAIN_ID
        )
          throw Error('This signer requires its paired private Frame profile.');
        if (!live) return null;
        const signer = live;
        const r = await signer.reserveFrame(userSalt, review);
        host.current();
        return { ...r, sign: () => signer.sign(r) };
      },
      async reserve(
        n: number,
        pk: string,
        installed: string | null,
        tx: unknown,
        expectedLength?: number
      ) {
        if (!live) return null;
        const signer = live;
        const r = await signer.reserve(n, pk, installed, tx, expectedLength);
        host.current();
        check(r, 'Retained signer ended. Unlock the encrypted backup again.');
        return { ...r, sign: () => signer.sign(r) };
      },
    };
  } catch (e) {
    host.signal?.removeEventListener('abort', retire);
    live?.close();
    throw e;
  }
}
export type PrivateWalletAccount = Awaited<
  ReturnType<typeof unlockPrivateProfile>
>;
type OwnerPayment = {
  calldata: string;
  chainId: bigint;
  maxFee: bigint;
  nonce: bigint;
  recipient: string;
  sendExecutionGas?: bigint;
  sender: string;
  tip: bigint;
  value: bigint;
  verifyStateGas: bigint;
};
export async function preparePrivateOwnerSignature(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  nonce: number,
  installed: string | null,
  payment: OwnerPayment,
  checkFeeOptions?: (gasLimits: bigint[]) => Promise<void>
) {
  host.current();
  const current = await account.owner(nonce),
    next = await account.owner(nonce + 1);
  const opening = ownerCommitment(
    chain,
    BigInt(nonce),
    current.salt,
    current.publicKey
  );
  check(
    nonce === 0
      ? installed === null && account.sender === '0x' + opening.slice(-40)
      : opening === installed,
    'Stored owner differs from this wallet.'
  );
  const successor = ownerCommitment(
    chain,
    BigInt(nonce + 1),
    next.salt,
    next.publicKey
  );
  const tx = { ...payment, authorization: concat([current.salt, successor]) };
  const key = sha256(current.publicKey);
  const gasFor = (signatureLength: number) =>
    ordinaryPaymentGasLimit(tx, key, 48 + signatureLength);
  const expectedLength =
    'nextSignatureBytes' in current ? current.nextSignatureBytes : 5777;
  check(
    [548, 564, 580, 5777].includes(expectedLength),
    'Unexpected next signature size.'
  );
  if (checkFeeOptions) await checkFeeOptions([gasFor(expectedLength)]);
  const reserved = await account.reserve(
    nonce,
    current.publicKey,
    installed,
    tx,
    expectedLength
  );
  const signatureBytes = reserved?.length ?? 5777;
  const digest = signingHash(tx, key, 48 + signatureBytes).slice(2);
  if (reserved)
    check(
      reserved.digest === digest,
      'Retained signer digest differs from the reviewed payment.'
    );
  let used = false;
  return {
    successor,
    signatureBytes,
    gasLimit: gasFor(signatureBytes),
    async sign() {
      host.current();
      check(!used, 'Signature approval already used.');
      used = true;
      const signature = reserved
        ? await reserved.sign()
        : await ('sign' in current && typeof current.sign === 'function'
            ? current.sign(digest)
            : Promise.reject(
                Error(
                  'Private signer ended. Unlock the encrypted backup again.'
                )
              ));
      check(
        signature.length === 2 * signatureBytes &&
          (reserved || signature.startsWith('ff')),
        'Unexpected private signature encoding.'
      );
      const { verified } = await host.run<{ verified: boolean }>(
        {
          type: 'verifyRegtestShrincsPayment',
          domain: 'private-zksys',
          publicKey: current.publicKey.slice(2),
          signature,
          digest,
        },
        host.current
      );
      check(verified, 'Private payment proof failed verification.');
      const signed = encodeSignedPayment(
        tx,
        current.publicKey,
        '0x' + signature
      );
      check(signed.digest === '0x' + digest, 'Private payment digest changed.');
      host.current();
      return signed;
    },
  };
}
function matchesPrivateManifest(
  manifest: ReturnType<typeof JSON.parse>,
  sender: string
) {
  return (
    JSON.stringify(Object.keys(manifest).sort()) === JSON.stringify(fields) &&
    manifest.profile === profile &&
    manifest.chain_id === Number(chain) &&
    manifest.sender === sender &&
    uint(manifest.balance) &&
    [
      manifest.guest_sha256,
      manifest.native_sha256,
      manifest.network_salt,
    ].every((v) => typeof v === 'string' && word.test(v))
  );
}
export function usesPrivateWalletManifest(text: string, sender: string) {
  try {
    return matchesPrivateManifest(JSON.parse(text), sender);
  } catch {
    return false;
  }
}
export function pairPrivateProfile(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  manifestText: string,
  port: string,
  key: string
) {
  const manifest = JSON.parse(manifestText);
  check(
    matchesPrivateManifest(manifest, account.sender),
    'Operator genesis does not match this wallet.'
  );
  check(
    /^[1-9][0-9]{0,4}$/.test(port) &&
      Number(port) <= 65535 &&
      /^[0-9a-f]{64}$/.test(key),
    'Invalid pairing key or loopback port.'
  );
  const genesis = sha256(toUtf8Bytes(JSON.stringify(manifest, fields))),
    url = new URL('http://127.0.0.1:' + port + '/').href;
  const call = async (method: string, params: Record<string, string>) => {
    host.current();
    const nonce = hexlify(random(host, 32)).slice(2),
      body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const mac = (direction: string, raw: string) =>
      computeHmac(
        'sha256',
        '0x' + key,
        toUtf8Bytes(direction + '\n' + nonce + '\n' + raw)
      ).slice(2);
    const abort = new AbortController(),
      timer = setTimeout(() => abort.abort(), 30000);
    try {
      const reply = host.nativePost
        ? await host.nativePost(Number(port), nonce, mac('request', body), body)
        : await (async () => {
            const response = await host.fetch(url, {
              method: 'POST',
              redirect: 'error',
              credentials: 'omit',
              signal: abort.signal,
              headers: {
                'Content-Type': 'application/json',
                'X-Zks-Nonce': nonce,
                'X-Zks-Auth': mac('request', body),
              },
              body,
            });
            check(
              response.ok &&
                !response.redirected &&
                (!response.url || response.url === url),
              'Private node refused the request.'
            );
            const raw = await boundedStreamResponseText(
              response,
              abort.signal,
              65536
            );
            return { raw, auth: response.headers.get('x-zks-auth') };
          })();
      const { raw } = reply;
      host.current();
      check(
        raw.length <= 65536 && reply.auth === mac('response', raw),
        'Private node authentication failed.'
      );
      const message = JSON.parse(raw);
      check(
        message.jsonrpc === '2.0' && message.id === 1 && !message.error,
        'Private node rejected the request.'
      );
      const r = message.result;
      if (r === null && method === 'zks_getPrivatePaymentReceipt') return null;
      check(
        r?.genesis_hash === genesis &&
          r.profile === profile &&
          r.chain_id === Number(chain) &&
          r.native_sha256 === manifest.native_sha256 &&
          r.guest_sha256 === manifest.guest_sha256,
        'Unexpected private chain identity.'
      );
      return r;
    } finally {
      clearTimeout(timer);
    }
  };
  const snapshot = async (a: string) => {
    const r = await call('zks_getPrivatePaymentAccount', { address: a });
    check(
      r.address === a &&
        word.test(r.root) &&
        r.code_empty === true &&
        Number.isSafeInteger(r.height) &&
        r.height >= 0 &&
        Number.isSafeInteger(r.nonce) &&
        r.nonce >= 0 &&
        uint(r.balance),
      'Invalid private account snapshot.'
    );
    return r;
  };
  return {
    genesis,
    async lookup(id: string) {
      check(word.test(id), 'Invalid signed transaction ID.');
      await call('zks_getPrivatePaymentProfile', {});
      const r = await call('zks_getPrivatePaymentReceipt', {
        transaction_id: id,
      });
      if (!r) return 'The paired node has no receipt for this transaction.';
      check(
        r.transaction_id === id &&
          word.test(r.root) &&
          Number.isSafeInteger(r.height) &&
          r.height > 0 &&
          typeof r.action_success === 'boolean' &&
          uint(r.fee_burned) &&
          uint(r.tip),
        'Invalid stored private receipt.'
      );
      return (
        'Committed at height ' +
        r.height +
        ' · Action ' +
        (r.action_success ? 'succeeded' : 'reverted') +
        ' · Fee ' +
        (BigInt(r.fee_burned) + BigInt(r.tip)) +
        ' · Root ' +
        r.root
      );
    },
    async review(recipient: string, amount: string) {
      check(
        address.test(recipient) &&
          !/^0x0{36}/.test(recipient) &&
          recipient !== account.sender &&
          uint(amount) &&
          BigInt(amount) > BigInt(0),
        'Enter a different recipient and a positive integer amount.'
      );
      await call('zks_getPrivatePaymentProfile', {});
      const before = await snapshot(account.sender),
        destination = await snapshot(recipient);
      check(
        before.root === destination.root &&
          before.base_fee === '1' &&
          before.block_gas_limit >= 1000000,
        'Unsupported private fee schedule or changing head.'
      );
      // The frame's maxFee caps the entire transaction. The priority fee is per gas.
      const tip = BigInt(1000000000),
        maxFee = BigInt(4000000),
        feeLimit = maxFee;
      const tx = {
        chainId: chain,
        nonce: BigInt(before.nonce),
        sender: account.sender,
        recipient,
        value: BigInt(amount),
        calldata: '0x',
        maxFee,
        tip,
        verifyStateGas: BigInt(183600),
      };
      const { successor, signatureBytes, sign } =
        await preparePrivateOwnerSignature(
          host,
          account,
          before.nonce,
          before.commitment,
          tx
        );
      const summary = {
        sender: account.sender,
        recipient,
        amount,
        genesis,
        parent: before.root,
        rotation: before.nonce,
        feeLimit: feeLimit.toString(),
        signatureBytes,
        successor,
      };
      let consumed = false;
      return {
        summary,
        async confirm(onSigned?: (id: string) => Promise<void>) {
          check(!consumed, 'Payment approval already used.');
          consumed = true;
          const fresh = await snapshot(account.sender);
          check(
            fresh.root === before.root,
            'Private chain advanced. Review again.'
          );
          const signed = await sign();
          await onSigned?.(signed.id);
          host.current();
          const receipt = await call('zks_sendPrivatePayment', {
            parent: before.root,
            raw: signed.raw,
          });
          const stored = await call('zks_getPrivatePaymentReceipt', {
            transaction_id: signed.id,
          });
          const after = await snapshot(account.sender),
            destAfter = await snapshot(recipient);
          return checkPrivateReceipt({
            receipt,
            stored,
            before,
            destination,
            after,
            destAfter,
            tx,
            id: signed.id,
            next: successor,
          });
        },
      };
    },
  };
}
