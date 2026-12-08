import type { FreshP2mrChannel } from './freshP2mrHost';
export type FreshReservation = {
  digest: string;
  length: number;
  token: string;
};
export type RetainedPrivateSigner = {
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
export function createRetainedPrivateSigner(
  password: string,
  worker: PrivateChannel
): Promise<RetainedPrivateSigner>;
export function createRetainedPrivateSigner(
  key: string,
  worker: PrivateChannel,
  payment: true
): Promise<FreshP2mrChannel>;
export async function createRetainedPrivateSigner(
  password: string,
  worker: PrivateChannel,
  payment = false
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
    if (payment) {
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
    const backup = await request<string>('create', { password });
    return {
      backup,
      owner: (rotation) => request('owner', { rotation }),
      frameOwner: (rotation) => request('frameOwner', { rotation }),
      reserveFrame: (userSalt, review) =>
        request('reserveFrame', {
          userSalt,
          review: JSON.parse(
            JSON.stringify(review, (_, value) =>
              typeof value === 'bigint' ? value.toString() : value
            )
          ),
        }),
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
