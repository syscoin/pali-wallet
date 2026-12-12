import {
  PALI_PQ_SIGN_IN,
  readPqSignInChallenge,
  type PqSignInChallenge,
  type PqSignInProof,
} from '../shared/pqSignIn.ts';
import { handlePqSignIn, type PqSignInHost } from './pqSignInApproval.ts';

type Pending = {
  challenge: PqSignInChallenge;
  assertCurrent(): void;
  sign(password: string): Promise<PqSignInProof>;
  used: boolean;
  proof?: PqSignInProof;
};

/** Proofs stay in background custody. The trusted popup returns only a decision. */
export function createExtensionPqSignInApprovals(
  makeId = () => crypto.randomUUID(),
  now = () => Math.floor(Date.now() / 1000)
) {
  const pending = new Map<string, Pending>();
  const unavailable = () =>
    new Error('PQ sign-in approval is no longer available');
  const read = (id: string) => {
    const allowed = pending.get(id);
    if (!allowed) throw unavailable();
    allowed.assertCurrent();
    return allowed;
  };
  return {
    prepare(
      input: unknown,
      origin: string,
      signal: AbortSignal,
      assertScope: () => void,
      makeHost: (
        password: string,
        assertCurrent: () => void
      ) => Pick<PqSignInHost, 'readAuthority' | 'signStateless' | 'verifyProof'>
    ) {
      if (signal.aborted || pending.size >= 16) throw unavailable();
      const challenge = readPqSignInChallenge(input, origin, now());
      const id = makeId();
      if (pending.has(id)) throw unavailable();
      const cancel = () => {
        pending.delete(id);
        signal.removeEventListener('abort', cancel);
      };
      const assertCurrent = () => {
        if (!pending.has(id) || signal.aborted) throw unavailable();
        assertScope();
        readPqSignInChallenge(challenge, origin, now());
      };
      pending.set(id, {
        challenge,
        assertCurrent,
        used: false,
        async sign(password) {
          const host = makeHost(password, assertCurrent);
          return handlePqSignIn(
            PALI_PQ_SIGN_IN,
            [challenge],
            {
              ...host,
              origin,
              assertCurrent,
              async requestConsent() {
                assertCurrent();
                return true;
              },
            },
            now
          );
        },
      });
      signal.addEventListener('abort', cancel, { once: true });
      return Object.freeze({
        id,
        cancel,
        take() {
          const proof = read(id).proof;
          if (!proof) throw unavailable();
          cancel();
          return proof;
        },
      });
    },
    review(id: string) {
      return read(id).challenge;
    },
    async approve(id: string, password: string) {
      const entry = read(id);
      if (
        entry.used ||
        typeof password !== 'string' ||
        !password ||
        password.length > 4096
      )
        throw unavailable();
      entry.used = true;
      const proof = await entry.sign(password);
      entry.assertCurrent();
      entry.proof = proof;
      return true;
    },
  };
}
