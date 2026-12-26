import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

export type GuardianQrDisplayProps = {
  frames: readonly string[];
  isCurrent(): boolean;
  label: string;
  next: string;
  previous: string;
};

type Reader = {
  close(): void;
  push(text: string): Promise<{ received: number; total: number } | undefined>;
};

export type GuardianQrInputProps<T> = {
  copy: {
    camera: string;
    cancel: string;
    images: string;
    instructions: string;
    invalid: string;
    reset: string;
    title: string;
  };
  createReader(done: (review: T) => void): Reader;
  handoff?: { resume: string; scope: string };
  isCurrent(): boolean;
  liveOnly?: true;
  onClose(): void;
  onReview(review: T): void;
};

export function useGuardianQrDisplay({
  frames,
  isCurrent,
}: GuardianQrDisplayProps) {
  const [index, setIndex] = useState(0);
  const [manual, setManual] = useState(false);
  const cycling =
    frames.length > 1 &&
    !manual &&
    /^PG1:(?:plan|request|receive|received):/.test(frames[0] ?? '');
  useEffect(() => {
    setIndex(0);
    setManual(false);
  }, [frames]);
  useEffect(() => {
    if (!cycling || !isCurrent()) return;
    const timer = setInterval(() => {
      if (!isCurrent()) return clearInterval(timer);
      setIndex((i) => (i + 1) % frames.length);
    }, 750);
    return () => clearInterval(timer);
  }, [cycling, frames, isCurrent]);
  const frame = frames[index];
  if (!isCurrent() || !frame?.startsWith('PG1:') || frame.length > 920) return;
  return {
    frame,
    index,
    cycling,
    progress: `${index + 1}/${frames.length}`,
    move: (step: number) => {
      if (!isCurrent()) return;
      setManual(true);
      setIndex((i) => Math.min(frames.length - 1, Math.max(0, i + step)));
    },
  };
}

type Images = (accept: (text: string) => Promise<boolean>) => Promise<void>;

// Only untrusted code text survives a picker-induced lock, for one explicit
// review on the same device. A new reader must revalidate everything.
let pending: { expires: number; parts: string[]; scope: string } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
const listeners = new Set<() => void>();
function observe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notify() {
  for (const listener of listeners) listener();
}
export function clearGuardianQrHandoff() {
  generation++;
  if (timer) clearTimeout(timer);
  if (pending) {
    pending = undefined;
    notify();
  }
}
function retain(scope: string, parts: string[]) {
  // Public invitations can resume after a lock. Replies require the live challenge.
  if (
    !parts.length ||
    parts.some(
      (part) =>
        part.length > 920 ||
        !/^PG1:(?:contact|pair|enroll|invite|plan|request|grant|approval|signed|rescue|handoff|receive):[a-f0-9]{64}:[1-9]\d?\/[1-9]\d?:[A-Za-z0-9+/]+={0,2}$/.test(
          part
        )
    )
  )
    return;
  const lifetime = 120_000;
  pending = { scope, expires: Date.now() + lifetime, parts };
  timer = setTimeout(clearGuardianQrHandoff, lifetime);
  notify();
}

// The scanner, image picker and verification callbacks can outlive the
// current screen. Each callback belongs only to the reader that started it.
export function useGuardianQrInput<T>(props: GuardianQrInputProps<T>) {
  const { createReader, isCurrent, onReview, copy } = props;
  const scope = props.handoff?.scope;
  const waiting = useSyncExternalStore(
    observe,
    () => !!scope && pending?.scope === scope && pending.expires > Date.now()
  );
  const live = useRef<Reader | undefined>(undefined);
  const [camera, setCamera] = useState(false);
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  function retire() {
    live.current?.close();
    live.current = undefined;
  }
  function reset() {
    if (scope) clearGuardianQrHandoff();
    retire();
    setBusy(false);
    setCamera(false);
    setProgress('');
  }
  useEffect(() => {
    setBusy(false);
    setCamera(false);
    setProgress('');
    return retire;
  }, [createReader]);

  function open() {
    if (!isCurrent()) return;
    if (!live.current) {
      const reader = createReader((review) => {
        if (live.current !== reader || !isCurrent()) return;
        reset();
        onReview(review);
      });
      live.current = reader;
    }
    return live.current;
  }
  function fail() {
    reset();
    setProgress(copy.invalid);
  }
  async function accept(reader: Reader, frame: string) {
    if (reader !== live.current || !isCurrent()) return false;
    try {
      const part = await reader.push(frame);
      if (reader !== live.current || !isCurrent()) return false;
      if (part) setProgress(`${part.received}/${part.total}`);
      return true;
    } catch {
      if (reader === live.current) fail();
      return false;
    }
  }
  async function images(load: Images) {
    let reader: Reader | undefined;
    try {
      const active = open();
      if (!active) return;
      reader = active;
      setBusy(true);
      if (!scope) {
        await load((text) => accept(active, text));
        return;
      }
      clearGuardianQrHandoff();
      const ticket = generation;
      const parts: string[] = [];
      await load(async (text) => {
        if (ticket !== generation) return false;
        if (parts.length === 24 || text.length > 920)
          throw Error('Invalid Guardian screenshots');
        parts.push(text);
        return true;
      });
      if (ticket !== generation) return;
      if (active !== live.current || !isCurrent()) {
        retain(scope, parts);
        return;
      }
      for (const text of parts) if (!(await accept(active, text))) break;
    } catch {
      if (!reader || reader === live.current) fail();
    } finally {
      if (reader && reader === live.current) setBusy(false);
    }
  }
  return {
    busy,
    camera,
    reset,
    progress,
    instructions: [copy.instructions, progress].filter(Boolean).join(' '),
    scan() {
      try {
        if (open()) setCamera(true);
      } catch {
        fail();
      }
    },
    onFrame(text: string) {
      if (live.current) void accept(live.current, text);
    },
    images,
    resume: waiting
      ? () => {
          if (
            !scope ||
            !isCurrent() ||
            pending?.scope !== scope ||
            pending.expires <= Date.now()
          )
            return;
          const { parts } = pending;
          clearGuardianQrHandoff();
          void images(async (collect) => {
            for (const part of parts) if (!(await collect(part))) break;
          });
        }
      : undefined,
    cancel() {
      reset();
      props.onClose();
    },
  };
}
