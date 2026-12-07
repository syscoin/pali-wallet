import { createNativeSentryPage } from './nativeHost';

const pageWindow = globalThis as typeof globalThis & {
  PaliSentryCrypto?: ReturnType<typeof createNativeSentryPage>;
  webkit?: {
    messageHandlers?: {
      PaliSentryCrypto?: { postMessage(json: string): void };
    };
  };
};
if (typeof window !== 'undefined') {
  const id = location.hostname.split('.')[0] ?? '';
  const makeWorker = () =>
    new Worker(
      new URL(
        /* webpackChunkName: "sentry-crypto" */ './sentryWorker.ts',
        import.meta.url
      )
    );
  const native = pageWindow.webkit?.messageHandlers?.PaliSentryCrypto;
  if (native) {
    const page = createNativeSentryPage(
      id,
      (json) => native.postMessage(json),
      makeWorker
    );
    pageWindow.PaliSentryCrypto = page;
    if (globalThis.isSecureContext && crypto.subtle) page.ready();
  } else {
    // Android transfers this capability only to the exact main-frame origin.
    window.addEventListener('message', function attach(event: MessageEvent) {
      if (
        event.data !== id ||
        event.ports.length !== 1 ||
        pageWindow.PaliSentryCrypto
      )
        return;
      const port = event.ports[0]!;
      const page = createNativeSentryPage(
        id,
        (json) => port.postMessage(json),
        makeWorker
      );
      pageWindow.PaliSentryCrypto = page;
      port.onmessage = ({ data }) => {
        try {
          const request = JSON.parse(data);
          if (request.id !== id) return;
          if (
            request.type === 'startSentry' &&
            typeof request.input === 'string'
          )
            page.startSentry(id, request.input);
          else if (request.type === 'cancelSentry') page.cancelSentry(id);
        } catch {
          page.cancelSentry(id);
        }
      };
      port.start();
      window.removeEventListener('message', attach);
      if (globalThis.isSecureContext && crypto.subtle) page.ready();
    });
  }
}
