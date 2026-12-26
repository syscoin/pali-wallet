import { boundedStreamResponseText } from '../shared/boundedHttp.ts';

import type { PrivateWalletHost } from './privateZksysProfile.ts';
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
export function privateLoopbackRpc(host: PrivateWalletHost, port: string) {
  check(
    /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535,
    'Invalid loopback port.'
  );
  const url = new URL('http://127.0.0.1:' + port + '/').href;
  return async (method: string, params: unknown[]) => {
    host.current();
    const body = JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 });
    let raw: string;
    if (host.nativePost) {
      // Empty credentials select the ordinary bounded loopback transport.
      raw = (await host.nativePost(Number(port), '', '', body)).raw;
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await host.fetch(url, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        check(
          response.ok &&
            !response.redirected &&
            (!response.url || response.url === url),
          'Ordinary node refused the request.'
        );
        raw = await boundedStreamResponseText(
          response,
          controller.signal,
          65536
        );
      } finally {
        clearTimeout(timer);
      }
    }
    host.current();
    check(raw.length <= 65536, 'RPC reply exceeded its size limit.');
    const reply = JSON.parse(raw);
    check(
      reply?.jsonrpc === '2.0' &&
        reply.id === 1 &&
        !reply.error &&
        'result' in reply,
      'Ordinary node rejected ' + method + '.'
    );
    return reply.result;
  };
}
