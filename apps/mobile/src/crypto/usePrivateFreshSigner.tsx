import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { WebView, type DomWebViewRef } from '@expo/dom-webview';
import { encodeBase64, toUtf8Bytes } from 'ethers';
import {
  createRetainedPrivateSigner,
  type PrivateChannel,
} from '../../../../source/wallet/privateFreshCapability';
import { privateFreshUri } from './privateFreshPage.generated';

type Session = {
  channel: PrivateChannel;
  ready(): void;
  fail(): void;
  id: number;
};
const source = { uri: privateFreshUri };
export function usePrivateFreshSigner() {
  const [session, show] = useState<Session | null>(null);
  const active = useRef<Session | null>(null),
    view = useRef<DomWebViewRef>(null),
    serial = useRef(0);
  const createFresh = useCallback(async (password: string) => {
    if (active.current) throw Error('Private signing session already exists.');
    let resolveReady!: () => void, rejectReady!: (e: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const id = ++serial.current;
    const retire = () => {
      if (active.current?.id !== id) return;
      active.current = null;
      show(null);
      rejectReady(Error('Native private signing session ended.'));
    };
    const channel: PrivateChannel = {
      onerror: () => {},
      onmessage: null,
      terminate: retire,
      postMessage(message) {
        if (active.current?.id !== id || !view.current)
          throw Error('Native private signer unavailable.');
        const encoded = encodeBase64(
          toUtf8Bytes(
            JSON.stringify(message, (_, v) =>
              typeof v === 'bigint' ? String(v) : v
            )
          )
        );
        view.current.injectJavaScript(
          "globalThis.paliFreshInput('" + encoded + "');true;"
        );
      },
    };
    const record = {
      id,
      channel,
      ready: resolveReady,
      fail() {
        channel.onerror();
        retire();
      },
    };
    active.current = record;
    show(record);
    const timer = setTimeout(record.fail, 20000);
    try {
      await ready;
      return await createRetainedPrivateSigner(password, channel);
    } catch (e) {
      retire();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') active.current?.fail();
    });
    return () => {
      sub.remove();
      active.current?.fail();
    };
  }, []);
  const host = session ? (
    <WebView
      key={session.id}
      ref={view}
      source={source}
      useExpoModulesBridge={false}
      webviewDebuggingEnabled={false}
      style={{ width: 1, height: 1 }}
      containerStyle={{ width: 1, height: 1 }}
      onRenderProcessGone={session.fail}
      onContentProcessDidTerminate={session.fail}
      onMessage={({ nativeEvent }) => {
        if (active.current !== session) return;
        try {
          if (nativeEvent.url !== source.uri || nativeEvent.data.length > 4096)
            throw Error();
          const r = JSON.parse(nativeEvent.data);
          if (r.ready === true) session.ready();
          else session.channel.onmessage?.({ data: r });
        } catch {
          session.fail();
        }
      }}
    />
  ) : null;
  return { host, createFresh };
}
