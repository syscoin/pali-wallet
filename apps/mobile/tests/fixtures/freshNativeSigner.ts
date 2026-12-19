import type { Browser } from '@playwright/test';
import { deliverFreshNativeReply } from '../../src/crypto/freshNativeReply.ts';
import { privateFreshUri } from '../../src/crypto/privateFreshPage.generated.ts';
import type { PrivateChannel } from '../../../../source/wallet/privateFreshCapability.ts';

export async function openFreshChannel(browser: Browser) {
  const page = await browser.newPage();
  const calls: string[] = [];
  let ready!: () => void;
  const boot = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const channel: PrivateChannel = {
    onerror: () => {},
    onmessage: null,
    terminate() {
      void page.close();
    },
    postMessage(data) {
      const encoded = Buffer.from(
        JSON.stringify(data, (_, v) =>
          typeof v === 'bigint' ? v.toString() : v
        )
      ).toString('base64');
      void page
        .evaluate((encoded) => (window as any).paliFreshInput(encoded), encoded)
        .catch(channel.onerror);
    },
  };
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) calls.push(r.url());
  });
  await page.exposeFunction('returnToMobile', (value: string) => {
    deliverFreshNativeReply(
      privateFreshUri,
      { url: privateFreshUri, data: value },
      { channel, ready, fail: () => channel.onerror() }
    );
  });
  await page.addInitScript(() => {
    (window as any).ReactNativeWebView = {
      postMessage: (window as any).returnToMobile,
    };
  });
  await page.goto(privateFreshUri);
  await Promise.race([
    boot,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(Error('Offline native signer did not start')),
        8000
      );
      timer.unref();
    }),
  ]);
  return { channel, calls };
}
