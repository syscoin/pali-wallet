import {
  PALI_PQ_SIGN_IN,
  PALI_PQ_SIGN_IN_VERSION,
  pqSignInDigest,
  readPqSignInChallenge,
  readPqSignInProof,
  verifyPqSignIn,
  type PqSignInAuthority,
  type PqSignInChallenge,
  type PqSignInOpening,
  type PqSignInVerify,
} from '../shared/pqSignIn.ts';
type RunPqSignInWorker = (
  job: {
    type: 'signRegtestShrincsPayment';
    domain: 'pq-signin';
    secretKey: string;
    digest: string;
  },
  assertCurrent: () => void
) => Promise<{ signature: string }>;

/** The transport provides only the attested site and current approval scope.
 * The wallet host owns the selected custody capability and all consent UI.
 */
export type PqSignInHost = Readonly<{
  origin: string;
  assertCurrent(): void;
  readAuthority(challenge: PqSignInChallenge): Promise<PqSignInAuthority>;
  requestConsent(challenge: PqSignInChallenge): Promise<boolean>;
  verifyProof?: PqSignInVerify;
  signStateless(
    challenge: PqSignInChallenge,
    digest: string
  ): Promise<{ opening: PqSignInOpening; signature: string }>;
}>;

/** A new request needs its own explicit approval. Never route personal_sign here. */
export async function handlePqSignIn(
  method: string,
  params: unknown,
  host: PqSignInHost,
  now = () => Math.floor(Date.now() / 1000)
) {
  if (
    method !== PALI_PQ_SIGN_IN ||
    !Array.isArray(params) ||
    params.length !== 1
  )
    throw new Error('Unsupported PQ sign-in request');
  const challenge = readPqSignInChallenge(params[0], host.origin, now());
  const check = () => {
    host.assertCurrent();
    readPqSignInChallenge(challenge, host.origin, now());
  };
  check();
  // Confirm both the wallet's selected account and the trusted network before the prompt.
  const readCurrentAuthority = async () => {
    const value = await host.readAuthority(challenge);
    check();
    if (
      challenge.address !== value.address ||
      challenge.chainId !== value.chainId ||
      challenge.genesisHash !== value.genesisHash
    )
      throw new Error('PQ sign-in account changed');
    return value;
  };
  const approvedAuthority = Object.freeze({
    ...(await readCurrentAuthority()),
  });
  const readAuthority = async () => {
    const value = await readCurrentAuthority();
    if (
      value.kind !== approvedAuthority.kind ||
      (value.kind === 'zksys-owner-v1' &&
        approvedAuthority.kind === 'zksys-owner-v1' &&
        (value.commitment !== approvedAuthority.commitment ||
          value.rotation !== approvedAuthority.rotation)) ||
      (value.kind === 'syscoin-shrincs-payment-dev' &&
        approvedAuthority.kind === 'syscoin-shrincs-payment-dev' &&
        value.hrp !== approvedAuthority.hrp)
    )
      throw new Error('PQ sign-in authority changed; request fresh approval');
    return value;
  };
  if (!(await host.requestConsent(challenge)))
    throw new Error('User rejected the request.');
  await readAuthority();
  const result = await host.signStateless(challenge, pqSignInDigest(challenge));
  check();
  const proof = readPqSignInProof({
    version: PALI_PQ_SIGN_IN_VERSION,
    opening: result.opening,
    signature: result.signature,
  });
  if (
    !(await verifyPqSignIn(
      challenge,
      proof,
      host.origin,
      readAuthority,
      host.verifyProof ?? verifyShrincsSignIn,
      now
    ))
  )
    throw new Error('Unable to verify the PQ sign-in proof');
  check();
  return proof;
}
export const verifyShrincsSignIn = async (
  publicKey: string,
  digest: string,
  signature: string
) => {
  const { verifyRegtestShrincsInWorker } = await import(
    './regtestShrincsPayment.ts'
  );
  return verifyRegtestShrincsInWorker(
    publicKey,
    digest,
    signature,
    'pq-signin'
  );
};

/** For custody code only: the seed never crosses the dapp/provider boundary. */
export async function signShrincsSignIn(
  run: RunPqSignInWorker,
  secretKey: string,
  digest: string,
  assertCurrent: () => void
): Promise<string> {
  assertCurrent();
  const result = await run(
    {
      type: 'signRegtestShrincsPayment',
      domain: 'pq-signin',
      secretKey,
      digest,
    },
    assertCurrent
  );
  assertCurrent();
  if (!/^ff[0-9a-f]{11552}$/.test(result.signature))
    throw new Error('PQ sign-in requires a stateless SHRINCS proof');
  return result.signature;
}
