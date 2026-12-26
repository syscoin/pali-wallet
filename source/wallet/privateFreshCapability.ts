import type { FreshP2mrChannel } from './freshP2mrHost';
import { guardianCustody, packGuardian } from './guardianCustody.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';
import { frameSlotSize, type PrivateFrameSlots } from './privateFrameSlots.ts';
export type FreshReservation = {
  digest: string;
  length: number;
  token: string;
};
export type RetainedPrivateSigner = Partial<
  ReturnType<typeof guardianCustody>
> & {
  backup: string;
  close(): void;
  frameOwner(
    rotation: number
  ): Promise<{ nextSignatureBytes: number; publicKey: string; salt: string }>;
  owner(
    rotation: number
  ): Promise<{ nextSignatureBytes: number; publicKey: string; salt: string }>;
  reserve(
    rotation: number,
    publicKey: string,
    installed: string | null,
    tx: unknown,
    expectedLength?: number
  ): Promise<FreshReservation | null>;
  reserveFrame(userSalt: string, review: unknown): Promise<FreshReservation>;
  sign(reservation: FreshReservation): Promise<string>;
};
export type PrivateChannel = {
  onerror: (...args: any[]) => void;
  onmessage: ((event: { data: any }) => void) | null;
  postMessage(input: unknown): void;
  terminate(): void;
};
export type FrameSignerOptions = {
  backup?: string;
  current?: () => void;
  slots?: PrivateFrameSlots;
};
export function createRetainedPrivateSigner(
  password: string,
  worker: PrivateChannel,
  options?: FrameSignerOptions
): Promise<RetainedPrivateSigner>;
export function createRetainedPrivateSigner(
  key: string,
  worker: PrivateChannel,
  payment: true
): Promise<FreshP2mrChannel>;
export async function createRetainedPrivateSigner(
  password: string,
  worker: PrivateChannel,
  mode: true | FrameSignerOptions = {}
): Promise<RetainedPrivateSigner | FreshP2mrChannel> {
  let serial = 0,
    closed = false;
  const pending = new Map<
    number,
    {
      reject(reason: Error): void;
      resolve(value: any): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
    for (const v of pending.values()) {
      clearTimeout(v.timer);
      v.reject(Error('Private signing session ended.'));
    }
    pending.clear();
  }
  worker.onerror = close;
  worker.onmessage = ({ data }) => {
    const r = pending.get(data.id);
    if (!r) return;
    pending.delete(data.id);
    clearTimeout(r.timer);
    if (data.error)
      r.reject(Error('Private signing reservation was consumed.'));
    else r.resolve(data.value);
  };
  function request<T>(op: string, params: Record<string, unknown>): Promise<T> {
    if (closed) return Promise.reject(Error('Private signing session ended.'));
    const id = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, timer: setTimeout(close, 30000) });
      worker.postMessage({ op, id, ...params });
    });
  }
  try {
    if (mode === true) {
      const record = await request<{ publicKey: string; wrapped: string }>(
        'createP2mr',
        { wrappingKey: password }
      );
      // Let earlier replies finish before terminating the WebView. The worker independently burns its own leaves.
      let remaining = 3,
        inFlight = 0;
      return {
        ...record,
        available: () => !closed && remaining > 0,
        async sign(digest: string) {
          if (closed || remaining === 0) return undefined;
          remaining--;
          inFlight++;
          try {
            return await request<string | undefined>('signP2mr', { digest });
          } finally {
            if (--inFlight === 0 && remaining === 0) close();
          }
        },
        close,
      };
    }
    const backup = await request<string>(mode.backup ? 'restore' : 'create', {
      password,
      backup: mode.backup,
    });
    if (mode.backup !== undefined && mode.backup !== backup)
      throw Error('Private signing profile differs from installed wallet.');
    const frameIndex = async (rotation: number) =>
      (await mode.slots?.next(backup, rotation)) ?? null;
    return {
      backup,
      ...guardianCustody({
        backup,
        slots: mode.slots,
        active() {
          if (closed) throw Error('Private signing session ended.');
          mode.current?.();
        },
        opening: (key: unknown) =>
          request('guardianOpening', { key: packGuardian(key) }),
        sign: (job: unknown) =>
          request<string>('guardianAuthorize', { job: packGuardian(job) }),
      }),
      owner: (rotation) => request('owner', { rotation }),
      async frameOwner(rotation) {
        const key = await request<
          Awaited<ReturnType<RetainedPrivateSigner['frameOwner']>>
        >('frameOwner', { rotation });
        return {
          ...key,
          nextSignatureBytes: frameSlotSize(await frameIndex(rotation)),
        };
      },
      async reserveFrame(userSalt, review) {
        const encoded = JSON.parse(
          JSON.stringify(review, (_, value) =>
            typeof value === 'bigint' ? value.toString() : value
          )
        );
        if (encoded?.chainId !== PRIVATE_FRAME_CHAIN_ID.toString())
          throw Error('This signer requires its paired private Frame profile.');
        const rotation = Number(encoded.rotation);
        const index = await frameIndex(rotation);
        const expected = frameSlotSize(index);
        if (encoded.signatureBytes !== expected)
          throw Error('Compact frame index changed. Review the payment again.');
        const reserved = await request<FreshReservation>('reserveFrame', {
          userSalt,
          review: encoded,
          index,
        });
        if (
          reserved.length !== expected ||
          '0x' + reserved.digest !== encoded.signingHash
        )
          throw Error(
            'Native signer reservation differs from the reviewed transaction.'
          );
        if (index !== null) await mode.slots!.consume(backup, rotation, index);
        if (closed) throw Error('Private signing session ended.');
        return reserved;
      },
      reserve: (rotation, publicKey, installed, tx, expectedLength) =>
        request('reserve', {
          rotation,
          publicKey,
          installed,
          tx,
          expectedLength,
        }),
      sign: (r: FreshReservation) =>
        request<string>('sign', { token: r.token, digest: r.digest }),
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}
