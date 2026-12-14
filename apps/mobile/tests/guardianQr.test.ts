import assert from 'node:assert/strict';
import test from 'node:test';
import { screenElements, screenFixture } from './screenFixture.ts';

test('only user-selected local screenshots enter the Guardian reader, one QR per file', async () => {
  const app = { currentState: 'active' };
  const received: string[] = [];
  const scanned: string[] = [];
  let paths = ['file:///tmp/a.png', 'content://files/b.jpg'];
  let codes = ['frame'];
  let size = 123;
  let load: Promise<void> | undefined;
  const screen = screenFixture(
    new URL('../src/screens/GuardianQr.tsx', import.meta.url),
    'GuardianQrInput',
    {
      'react-native': { AppState: app, View: 'View' },
      'react-native-qrcode-svg': 'QRCode',
      'expo-camera': {
        scanFromURLAsync: async (uri: string) => {
          scanned.push(uri);
          return codes.map((data) => ({ data }));
        },
      },
      'expo-file-system': {
        File: {
          pickFileAsync: async () => ({
            canceled: !paths.length,
            result: paths.map((uri) => ({ uri, size })),
          }),
        },
      },
      '../../../../source/shared/useGuardianQr': {
        useGuardianQrInput: () => ({
          images: (
            submit: (
              accept: (code: string) => Promise<boolean>
            ) => Promise<void>
          ) => {
            load = submit(async (code) => {
              received.push(code);
              return true;
            });
          },
        }),
      },
      '../ui': { Button: 'Button', Text: 'Text' },
      './QrScanner': {},
    }
  );
  function pick(allowResume = false) {
    const tree = screen.render({
      handoff: allowResume ? { scope: 'wallet', resume: 'Review' } : undefined,
      copy: { images: 'Images' },
      isCurrent: () => true,
    });
    screenElements(tree)
      .find((node) => node.props.title === 'Images')!
      .props.onPress();
    return load!;
  }
  try {
    const live = screenElements(
      screen.render({
        liveOnly: true,
        copy: { images: 'Images', camera: 'Camera' },
        isCurrent: () => true,
      })
    );
    assert.ok(live.some((node) => node.props.title === 'Camera'));
    assert.ok(!live.some((node) => node.props.title === 'Images'));
    await pick();
    assert.deepEqual(received, ['frame', 'frame']);
    paths = ['https://invalid.example/image'];
    await assert.rejects(pick(), /Invalid/);
    assert.equal(scanned.length, 2);
    paths = [];
    await pick();
    paths = ['file:///tmp/c.png'];
    size = 13 * 1024 * 1024;
    await assert.rejects(pick(), /Invalid/);
    assert.equal(scanned.length, 2);
    size = 123;
    codes = ['first', 'second'];
    await assert.rejects(pick(), /Expected one/);
    app.currentState = 'background';
    await pick();
    assert.equal(scanned.length, 3);
    assert.equal(received.length, 2);
    const qr = 'PG1:plan:' + 'a'.repeat(64) + ':1/1:YQ==';
    codes = [qr];
    await pick(true);
    assert.equal(received.at(-1), qr);
    app.currentState = 'active';
    await pick(true);
    assert.deepEqual(scanned.slice(-2), [paths[0], paths[0]]);
  } finally {
    screen.close();
  }
});

test('camera keeps collecting Guardian parts and discards stale frames after blur and close', async () => {
  const seen: string[] = [];
  const listeners = new Map<string, () => void>();
  const listen = (name: string, cb: () => void) => {
    listeners.set(name, cb);
    return { remove: () => listeners.delete(name) };
  };
  const granted = async () => ({ granted: true });
  const screen = screenFixture(
    new URL('../src/screens/QrScanner.native.tsx', import.meta.url),
    'QrScanner',
    {
      'react-native': {
        AppState: { currentState: 'active', addEventListener: listen },
        BackHandler: { addEventListener: listen },
        Platform: { OS: 'android' },
        View: 'View',
        StyleSheet: { create: (v: unknown) => v },
      },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      'expo-camera': {
        CameraView: 'CameraView',
        Camera: { getCameraPermissionsAsync: granted },
      },
      '../platform/cameraPermission': {
        requestNativeCameraPermission: granted,
      },
      '../ui': { Screen: 'Screen', colors: {}, Header: 'Header', Text: 'Text' },
    }
  );
  const props = {
    copy: {},
    onClose: () => {},
    onFrame: (part: string) => seen.push(part),
  };
  const render = () => screenElements(screen.render(props));
  const camera = () =>
    render().find((node) => node.type === 'CameraView')!.props.onBarcodeScanned;
  render();
  await new Promise((resolve) => setImmediate(resolve));
  const first = camera();
  first({ data: 'a' });
  first({ data: 'b' });
  listeners.get('blur')!();
  first({ data: 'old' });
  listeners.get('focus')!();
  await new Promise((resolve) => setImmediate(resolve));
  const second = camera();
  second({ data: 'c' });
  screen.close();
  second({ data: 'old' });
  assert.deepEqual(seen, ['a', 'b', 'c']);
});

test('inline Guardian scan uses the full wallet modal and retires its reader on back', () => {
  let closed = 0;
  const reset = () => {
    closed++;
  };
  const screen = screenFixture(
    new URL('../src/screens/GuardianQr.tsx', import.meta.url),
    'GuardianQrInput',
    {
      'react-native': { AppState: { currentState: 'active' } },
      'react-native-qrcode-svg': 'QRCode',
      'expo-camera': {},
      'expo-file-system': {},
      '../../../../source/shared/useGuardianQr': {
        useGuardianQrInput: () => ({
          camera: true,
          instructions: 'Scan all parts',
          reset,
        }),
      },
      '../ui': {},
      './QrScanner': { QrScanner: 'Scanner' },
    }
  );
  try {
    const rendered = screen.render({ copy: {}, isCurrent: () => true });
    assert.equal(rendered.type, 'Modal');
    const scanner = screenElements(rendered).find((e) => e.type === 'Scanner')!;
    assert.equal(scanner.props.onClose, reset);
    assert.equal(scanner.props.copy.unavailable, scanner.props.copy.permission);
    assert.equal(scanner.props.copy.webUnavailable, 'Scan all parts');
    rendered.props.onRequestClose();
    assert.equal(closed, 1);
    assert.equal(screen.render({ copy: {}, isCurrent: () => false }), null);
  } finally {
    screen.close();
  }
});
