import {
  createRetainedPrivateSigner,
  type PrivateChannel,
  type FrameSignerOptions,
} from './privateFreshCapability';
export type { RetainedPrivateSigner } from './privateFreshCapability';
export async function createFreshPrivateSigner(
  password: string,
  options?: FrameSignerOptions
) {
  return createRetainedPrivateSigner(
    password,
    new Worker(
      new URL('./privateFreshWorker.ts', import.meta.url)
    ) as unknown as PrivateChannel,
    options
  );
}
