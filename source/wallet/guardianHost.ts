import { guardianAccounts } from './guardianAccounts.ts';
import { guardianVerifier } from './guardianVerifier.ts';
import { privateLoopbackRpc } from './privateLoopbackRpc.ts';
import type { privateReceiptJournal } from './privateReceiptJournal.ts';
import type {
  PrivateWalletAccount,
  PrivateWalletHost,
} from './privateZksysProfile.ts';

export function guardianHostFor(
  host: PrivateWalletHost,
  primary: PrivateWalletAccount,
  port: string,
  storage: Pick<ReturnType<typeof privateReceiptJournal>, 'guardianVault'>,
  onClose: () => void
) {
  if (
    !primary.guardianOpening ||
    !primary.guardianDevice ||
    !storage.guardianVault
  )
    return null;
  let active = true;
  function check() {
    if (!active || host.signal?.aborted) throw Error('Guardian session ended.');
    host.current();
  }
  function current() {
    try {
      check();
      return true;
    } catch {
      return false;
    }
  }
  const scoped = { ...host, current: check };
  let request: ReturnType<typeof privateLoopbackRpc>;
  try {
    request = privateLoopbackRpc(scoped, port);
  } catch {
    // An incomplete port in the settings form has no active transport.
    return null;
  }
  const vault = storage.guardianVault(primary, check);
  const selected = guardianAccounts(scoped, primary);
  const accounts = Object.freeze({
    ...selected,
    close() {
      if (!active) return;
      const reopen = current();
      active = false;
      selected.close();
      if (reopen) onClose();
    },
  });
  const verify = guardianVerifier(host.run, check);
  const result = { request, primary, current, verify, vault, accounts };
  Object.defineProperty(result, 'primary', { enumerable: false });
  return Object.freeze(result);
}
