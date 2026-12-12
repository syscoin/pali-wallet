import {
  PALI_PQ_SIGN_IN,
  PQ_SIGN_IN_MAX_AGE_SECONDS,
  readPqSignInProof,
  readPqSignInChallenge,
  type PqSignInChallenge,
} from './pqSignIn.ts';

type Wire = {
  method: typeof PALI_PQ_SIGN_IN;
  params: readonly [PqSignInChallenge];
};
export type PqSignInConnection =
  | { kind: 'direct'; request(input: Wire): Promise<unknown> }
  | {
      kind: 'walletconnect';
      /** Use approvals for the selected topic and namespace, not proposal metadata. */
      approval():
        | Readonly<{
            topic: string;
            expiry: number;
            methods: readonly string[];
            accounts: readonly string[];
          }>
        | undefined;
      request(
        input: Readonly<{
          topic: string;
          chainId: string;
          expiry: number;
          request: Wire;
        }>
      ): Promise<unknown>;
    };

/** Transport shim only. The relying party still verifies the server-issued challenge and proof. */
export async function requestPqSignIn(
  connection: PqSignInConnection,
  challenge: PqSignInChallenge,
  now = () => Math.floor(Date.now() / 1000)
) {
  challenge = readPqSignInChallenge(challenge, challenge.origin, now());
  const request: Wire = {
    method: PALI_PQ_SIGN_IN,
    params: [challenge] as const,
  };
  if (connection.kind === 'direct')
    return readPqSignInProof(await connection.request(request));
  const account = `${challenge.chainId}:${challenge.address}`;
  const identity = () => {
    const grant = connection.approval();
    if (
      !grant ||
      !/^[0-9a-f]{64}$/.test(grant.topic) ||
      !Number.isSafeInteger(grant.expiry) ||
      grant.expiry <= now() ||
      !grant.methods.includes(PALI_PQ_SIGN_IN) ||
      !grant.accounts.includes(account)
    )
      throw new Error(
        'This WalletConnect session does not authorize PQ sign-in for the account'
      );
    return grant.topic;
  };
  const topic = identity();
  const proof = await connection.request({
    topic,
    chainId: challenge.chainId,
    // Sign Client's minimum TTL is five minutes. The wallet still enforces
    // the earlier signed challenge deadline, including a challenge already in flight.
    expiry: PQ_SIGN_IN_MAX_AGE_SECONDS,
    request,
  });
  if (identity() !== topic) throw new Error('WalletConnect session changed');
  return readPqSignInProof(proof);
}
