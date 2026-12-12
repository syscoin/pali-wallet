import {
  createRetainedPrivateSigner,
  type PrivateChannel,
} from './privateFreshCapability';
export type { RetainedPrivateSigner } from './privateFreshCapability';
export async function createFreshPrivateSigner(password: string) {
  return createRetainedPrivateSigner(
    password,
    new Worker(
      new URL('./privateFreshWorker.ts', import.meta.url)
    ) as unknown as PrivateChannel
  );
}
