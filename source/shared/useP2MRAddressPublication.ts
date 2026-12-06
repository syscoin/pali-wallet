import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const REFRESH_MS = 15_000;

export function useP2MRAddressPublication(
  scope: string | undefined,
  read: ((signal: AbortSignal) => Promise<boolean>) | undefined
) {
  const owner = useMemo(
    () => ({ scope, pending: undefined as AbortController | undefined }),
    [scope]
  );
  const current = useRef<typeof owner | undefined>(owner);
  current.current = owner;
  const reader = useRef(read);
  reader.current = read;
  const [approved, setApproved] = useState<typeof owner>();
  const check = useCallback(async () => {
    if (current.current !== owner) return false;
    if (scope === undefined) return true;
    owner.pending?.abort();
    const request = new AbortController();
    owner.pending = request;
    let active = false;
    try {
      active = (await reader.current?.(request.signal)) === true;
    } catch {
      /* Status is unavailable. */
    }
    if (request.signal.aborted || current.current !== owner) return false;
    setApproved(active ? owner : undefined);
    return active;
  }, [owner, scope]);
  useEffect(() => {
    current.current = owner;
    let interval: ReturnType<typeof setInterval> | undefined;
    if (scope !== undefined) {
      const refresh = () => {
        setApproved(undefined);
        void check();
      };
      refresh();
      interval = setInterval(refresh, REFRESH_MS);
    }
    return () => {
      if (interval !== undefined) clearInterval(interval);
      owner.pending?.abort();
      if (current.current === owner) current.current = undefined;
    };
  }, [owner, scope, check]);
  return { active: scope === undefined || approved === owner, check };
}
