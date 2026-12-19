import { QRCodeCanvas } from 'qrcode.react';
import React from 'react';

import {
  type GuardianQrDisplayProps,
  type GuardianQrInputProps,
  useGuardianQrDisplay,
  useGuardianQrInput,
} from '../shared/useGuardianQr';

import { SecretQrCamera } from './SecretQrImport';

export function GuardianQrDisplay(props: GuardianQrDisplayProps) {
  const page = useGuardianQrDisplay(props);
  if (!page) return null;
  return (
    <div className="text-center">
      <QRCodeCanvas
        value={page.frame}
        level="L"
        size={327}
        includeMargin
        role="img"
        aria-label={props.label}
        className="mx-auto block max-w-full"
        style={{ height: 'auto' }}
      />
      {props.frames.length > 1 && (
        <div className="mt-3 flex items-center justify-between gap-2">
          <button
            type="button"
            className="min-h-[44px] min-w-0 flex-1 rounded-full bg-surface-elevated px-3 text-brand-blue100 disabled:opacity-50"
            disabled={!page.index}
            onClick={() => page.move(-1)}
          >
            {props.previous}
          </button>
          <span role={page.cycling ? undefined : 'status'}>
            {page.progress}
          </span>
          <button
            type="button"
            className="min-h-[44px] min-w-0 flex-1 rounded-full bg-surface-elevated px-3 text-brand-blue100 disabled:opacity-50"
            disabled={page.index === props.frames.length - 1}
            onClick={() => page.move(1)}
          >
            {props.next}
          </button>
        </div>
      )}
    </div>
  );
}

async function readImage(file: File) {
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    !file.size ||
    file.size > 12 * 1024 * 1024
  )
    throw Error('Invalid QR screenshot');
  const { default: decode } = await import('jsqr');
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context || image.width * image.height > 32_000_000)
      throw Error('Invalid screenshot size');
    // A second scale helps when an image was downsampled for sharing.
    for (const limit of [2048, 1280]) {
      const scale = Math.min(
        limit === 2048 ? 1 : 2,
        limit / Math.max(image.width, image.height)
      );
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = decode(pixels.data, canvas.width, canvas.height);
      if (code) return code.data;
    }
    throw Error('No QR code');
  } finally {
    image.close();
    canvas.width = canvas.height = 0;
  }
}

// The authenticated view may unmount while the OS file dialog is active.
// A detached local picker still receives the result in a surviving page.
function pickScreenshots() {
  return new Promise<File[]>((resolve) => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = 'image/png,image/jpeg,image/webp';
    picker.oncancel = () => resolve([]);
    picker.onchange = () => resolve(Array.from(picker.files ?? []));
    picker.click();
  });
}

export function GuardianQrInput<T>(props: GuardianQrInputProps<T>) {
  const input = useGuardianQrInput(props);
  const { copy, isCurrent } = props;
  if (!isCurrent()) return null;
  function upload() {
    void input.images(async (accept) => {
      const files = await pickScreenshots();
      if (files.length > 24) throw Error('Too many screenshots');
      for (const file of files) {
        if (
          (!props.handoff && !isCurrent()) ||
          !(await accept(await readImage(file)))
        )
          break;
      }
    });
  }
  return input.camera ? (
    <SecretQrCamera
      frames={{
        title: copy.title,
        instructions: input.instructions,
        onFrame: input.onFrame,
      }}
      onClose={input.reset}
    />
  ) : (
    <div className="flex flex-col gap-2">
      <p role="status">{input.instructions}</p>
      <button type="button" disabled={input.busy} onClick={input.scan}>
        {copy.camera}
      </button>
      {props.handoff && input.resume && (
        <button type="button" disabled={input.busy} onClick={input.resume}>
          {props.handoff.resume}
        </button>
      )}
      <button type="button" disabled={input.busy} onClick={upload}>
        {copy.images}
      </button>
      {(input.progress || input.busy) && (
        <button type="button" onClick={input.reset}>
          {copy.reset}
        </button>
      )}
      <button type="button" onClick={input.cancel}>
        {copy.cancel}
      </button>
    </div>
  );
}
