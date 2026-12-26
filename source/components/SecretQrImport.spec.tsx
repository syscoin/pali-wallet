/** @jest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import decode from 'jsqr';
import React from 'react';

import { clearGuardianQrHandoff } from '../shared/useGuardianQr';

import { GuardianQrDisplay, GuardianQrInput } from './GuardianQr';
import { SecretQrImport } from './SecretQrImport';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('qrcode.react', () => ({
  QRCodeCanvas: ({ value }: { value: string }) => <div>{value}</div>,
}));
jest.mock('jsqr', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('components/Icon/Icon', () => ({ QrcodeOutlined: () => null }));
jest.mock('components/Modal/Modal', () => ({
  Modal: ({ children }) => children,
}));
jest.mock('components/Dialog/Dialog', () => ({
  CenterPanel: ({ children }) => children,
  DialogBody: ({ children }) => children,
  DialogHeader: ({ onClose }: { onClose(): void }) => (
    <button onClick={onClose}>Close</button>
  ),
}));

const getUserMedia = jest.fn();
const stop = jest.fn();
const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  jest.spyOn(document, 'hasFocus').mockReturnValue(true);
  jest
    .spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get')
    .mockReturnValue(640);
  jest
    .spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get')
    .mockReturnValue(480);
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        drawImage: jest.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray() }),
      } as unknown as CanvasRenderingContext2D)
  );
});

afterEach(() => {
  clearGuardianQrHandoff();
  jest.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'permissions');
  delete document.documentElement.dataset.paliView;
});

test('offers a wallet tab when the toolbar needs camera permission', async () => {
  document.documentElement.dataset.paliView = 'toolbar-popup';
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: jest.fn().mockResolvedValue({ state: 'prompt' }) },
  });
  chrome.runtime.getURL = (path) => `chrome-extension://test/${path}`;
  render(
    <SecretQrImport kind="recoveryPhrase" restartRecovery onScan={jest.fn()} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'secretQr.scan' }));
  const open = await screen.findByRole('link', { name: 'send.openWalletTab' });
  expect(open.getAttribute('href')).toBe('chrome-extension://test/app.html#/');
  expect(getUserMedia).not.toHaveBeenCalled();
});

test('only supplies a matching scan after the user opens the camera', async () => {
  const onScan = jest.fn();
  const key = `0x${'1'.repeat(64)}`;
  jest
    .mocked(decode)
    .mockReturnValueOnce({ data: `0x${'1'.repeat(40)}` } as ReturnType<
      typeof decode
    >);
  jest
    .mocked(decode)
    .mockReturnValueOnce({ data: key } as ReturnType<typeof decode>);
  getUserMedia.mockResolvedValueOnce(stream);

  render(<SecretQrImport kind="privateKey" onScan={onScan} />);
  expect(getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'secretQr.scan' }));
  await screen.findByText('secretQr.scanInvalid');
  expect(onScan).not.toHaveBeenCalled();
  await waitFor(() => expect(onScan).toHaveBeenCalledWith(key));
  expect(onScan).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
});

test('stops a camera whose permission resolves after the scanner closes', async () => {
  const onScan = jest.fn();
  let grant!: (value: MediaStream) => void;
  getUserMedia.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = resolve;
    })
  );
  render(<SecretQrImport kind="recoveryPhrase" onScan={onScan} />);
  fireEvent.click(screen.getByRole('button', { name: 'secretQr.scan' }));
  await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await act(async () => grant(stream));
  expect(stop).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
  expect(onScan).not.toHaveBeenCalled();
});

const copy = {
  title: 'Guardian',
  instructions: 'Scan all parts',
  camera: 'Camera',
  images: 'Images',
  invalid: 'Invalid',
  reset: 'Reset',
  cancel: 'Cancel',
};

function reader(done: (value: string) => void) {
  const frames = new Set<string>();
  return {
    async push(text: string) {
      frames.add(text);
      if (frames.size === 2) done('review');
      return { received: frames.size, total: 2 };
    },
    close: () => frames.clear(),
  };
}

test('Guardian camera failure offers settings without suggesting manual input', async () => {
  getUserMedia.mockRejectedValueOnce(new Error('Camera unavailable'));
  render(
    <GuardianQrInput
      copy={copy}
      isCurrent={() => true}
      createReader={reader}
      onClose={jest.fn()}
      onReview={jest.fn()}
    />
  );
  fireEvent.click(screen.getByText(copy.camera));
  await screen.findByText('secretQr.cameraPermission');
});

test('Guardian camera continues through repeated parts and stops for the final review', async () => {
  const onReview = jest.fn();
  const scan = jest.mocked(decode);
  scan.mockReturnValueOnce({ data: 'part-1' } as ReturnType<typeof decode>);
  scan.mockReturnValueOnce({ data: 'part-1' } as ReturnType<typeof decode>);
  scan.mockReturnValueOnce({ data: 'part-2' } as ReturnType<typeof decode>);
  getUserMedia.mockResolvedValueOnce(stream);
  render(
    <GuardianQrInput
      copy={copy}
      isCurrent={() => true}
      createReader={reader}
      onClose={jest.fn()}
      onReview={onReview}
    />
  );
  fireEvent.click(screen.getByText(copy.camera));
  await screen.findByText('Scan all parts 1/2');
  expect(onReview).not.toHaveBeenCalled();
  await waitFor(() => expect(onReview).toHaveBeenCalledTimes(1));
  expect(onReview).toHaveBeenCalledWith('review');
  expect(stop).toHaveBeenCalled();
});

function localPicker() {
  const pickers: HTMLInputElement[] = [];
  jest
    .spyOn(HTMLInputElement.prototype, 'click')
    .mockImplementation(function (this: HTMLInputElement) {
      pickers.push(this);
    });
  return () => pickers[pickers.length - 1];
}

test('screenshots stay local, allow rescan, and drop an in-flight decode after cancel', async () => {
  const onReview = jest.fn(),
    onClose = jest.fn(),
    close = jest.fn();
  const image = { width: 512, height: 512, close };
  let finish;
  const read = jest.fn().mockResolvedValue(image);
  Object.defineProperty(global, 'createImageBitmap', {
    configurable: true,
    value: read,
  });
  try {
    const scan = jest.mocked(decode);
    scan.mockReturnValueOnce({ data: 'a' } as ReturnType<typeof decode>);
    scan.mockReturnValueOnce({ data: 'b' } as ReturnType<typeof decode>);
    scan.mockReturnValueOnce({ data: 'a' } as ReturnType<typeof decode>);
    render(
      <GuardianQrInput
        copy={copy}
        isCurrent={() => true}
        createReader={reader}
        onClose={onClose}
        onReview={onReview}
      />
    );
    const local = localPicker();
    const upload = (type = 'image/png') => {
      fireEvent.click(screen.getByText(copy.images));
      fireEvent.change(local(), {
        target: { files: [new File(['data'], 'code', { type })] },
      });
    };
    upload('text/plain');
    await screen.findByText('Scan all parts Invalid');
    expect(read).not.toHaveBeenCalled();
    upload();
    await screen.findByText('Scan all parts 1/2');
    fireEvent.click(screen.getByText(copy.reset));
    upload();
    await screen.findByText('Scan all parts 1/2');
    expect(onReview).not.toHaveBeenCalled();
    upload();
    await waitFor(() => expect(onReview).toHaveBeenCalledTimes(1));
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    upload();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    fireEvent.click(screen.getByText(copy.cancel));
    await act(async () => finish(image));
    expect(close).toHaveBeenCalledTimes(4);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(getUserMedia).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(global, 'createImageBitmap');
  }
});

test('Guardian display pages through only while the account is current', () => {
  const props = {
    frames: ['PG1:one', 'PG1:two'],
    label: 'Guardian',
    previous: 'Back',
    next: 'Next',
  };
  const view = render(<GuardianQrDisplay {...props} isCurrent={() => true} />);
  expect(screen.getByText('PG1:one')).toBeDefined();
  fireEvent.click(screen.getByText('Next'));
  expect(screen.getByText('PG1:two')).toBeDefined();
  view.rerender(<GuardianQrDisplay {...props} isCurrent={() => false} />);
  expect(view.container.childElementCount).toBe(0);
});

test.each(['plan', 'request', 'receive', 'received'])(
  'Guardian cycles multipart %s codes until manual paging',
  (kind) => {
    jest.useFakeTimers();
    try {
      const frames = ['one', 'two'].map((part) => 'PG1:' + kind + ':' + part);
      const props = {
        frames,
        label: 'Guardian',
        previous: 'Back',
        next: 'Next',
      };
      const view = render(
        <GuardianQrDisplay {...props} isCurrent={() => true} />
      );
      expect(screen.getByText(frames[0])).toBeDefined();
      act(() => {
        jest.advanceTimersByTime(750);
      });
      expect(screen.getByText(frames[1])).toBeDefined();
      act(() => {
        jest.advanceTimersByTime(750);
      });
      fireEvent.click(screen.getByText('Next'));
      act(() => {
        jest.advanceTimersByTime(750);
      });
      expect(screen.getByText(frames[1])).toBeDefined();
      view.rerender(<GuardianQrDisplay {...props} isCurrent={() => false} />);
      expect(view.container.childElementCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  }
);

test('locked screenshot handoff is explicit, short-lived, scoped and read once', async () => {
  jest.useFakeTimers();
  const image = { width: 512, height: 512, close: jest.fn() };
  Object.defineProperty(global, 'createImageBitmap', {
    configurable: true,
    value: async () => image,
  });
  const onReview = jest.fn(),
    resume = 'Review imported QR';
  const draw = (scope: string) =>
    render(
      <GuardianQrInput
        copy={copy}
        isCurrent={() => true}
        onClose={jest.fn()}
        createReader={reader}
        onReview={onReview}
        handoff={{ scope, resume }}
      />
    );
  const local = localPicker();
  const first = new File(['data'], 'same.png', { type: 'image/png' });
  async function pick(valid = true, cancel = false) {
    const page = draw('A');
    fireEvent.click(screen.getByText(copy.images));
    if (cancel) fireEvent.click(screen.getByText(copy.cancel));
    page.unmount();
    for (const index of [1, 2])
      jest.mocked(decode).mockReturnValueOnce({
        data: valid
          ? 'PG1:grant:' + 'a'.repeat(64) + ':' + index + '/2:YQ=='
          : 'unrelated image',
      } as ReturnType<typeof decode>);
    await act(async () => {
      fireEvent.change(local(), { target: { files: [first, first] } });
    });
  }
  try {
    await pick();
    expect(onReview).not.toHaveBeenCalled();
    const other = draw('B');
    expect(screen.queryByText(resume)).toBeNull();
    other.unmount();
    const active = draw('A');
    expect(onReview).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByText(resume));
    });
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(resume)).toBeNull();
    active.unmount();
    await pick();
    const expired = draw('A');
    expect(screen.getByText(resume)).toBeDefined();
    act(() => jest.advanceTimersByTime(120001));
    expect(screen.queryByText(resume)).toBeNull();
    expired.unmount();
    await pick(false);
    const unrelated = draw('A');
    expect(screen.queryByText(resume)).toBeNull();
    unrelated.unmount();
    await pick(true, true);
    draw('A');
    expect(screen.queryByText(resume)).toBeNull();
    expect(onReview).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    Reflect.deleteProperty(global, 'createImageBitmap');
  }
});
