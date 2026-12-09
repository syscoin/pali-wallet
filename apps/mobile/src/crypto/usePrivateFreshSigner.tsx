import {
  deliverFreshNativeReply,
  retireFreshHostOnState,
} from './freshNativeReply';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { WebView, type DomWebViewRef } from '@expo/dom-webview';
import { encodeBase64, toUtf8Bytes } from 'ethers';
import {
  createRetainedPrivateSigner,
  type PrivateChannel,
  type FrameSignerOptions,
} from '../../../../source/wallet/privateFreshCapability';
import { privateFreshUri } from './privateFreshPage.generated';

type Session = {
  channel: PrivateChannel;
  ready(): void;
  fail(): void;
  id: number;
};
const source = { uri: privateFreshUri };
const noPrompt = () => false;
export function usePrivateFreshSigner(ownedPrompt: () => boolean = noPrompt) {
  const [session, show] = useState<Session | null>(null);
  const active = useRef<Session | null>(null),
    view = useRef<DomWebViewRef>(null),
    serial = useRef(0);
  const open = useCallback(async (signal?: AbortSignal) => {
    if (signal?.aborted) throw Error('Private signing session ended.');
    if (active.current) throw Error('Private signing session already exists.');
    let resolveReady!: () => void, rejectReady!: (e: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const id = ++serial.current;
    const retire = () => {
      if (active.current?.id !== id) return;
      signal?.removeEventListener('abort', record.fail);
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
    signal?.addEventListener('abort', record.fail, { once: true });
    active.current = record;
    show(record);
    const timer = setTimeout(record.fail, 20000);
    try {
      await ready;
      return channel;
    } catch (e) {
      retire();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (retireFreshHostOnState(s, ownedPrompt)) active.current?.fail();
    });
    return () => {
      sub.remove();
      active.current?.fail();
    };
  }, [ownedPrompt]);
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
        deliverFreshNativeReply(source.uri, nativeEvent, session);
      }}
    />
  ) : null;
  const createFresh = useCallback(
    async (password: string, options?: FrameSignerOptions) =>
      createRetainedPrivateSigner(password, await open(), options),
    [open]
  );
  const createP2mr = useCallback(
    async (key: string, signal?: AbortSignal) =>
      createRetainedPrivateSigner(key, await open(signal), true),
    [open]
  );
  return { host, createFresh, createP2mr };
}
