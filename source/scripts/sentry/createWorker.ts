export const createSentryWorker = () =>
  new Worker(new URL('./worker.ts', import.meta.url));
