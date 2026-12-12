# Pali post-quantum sign-in (development)

A site obtains a short-lived challenge from its own backend, then calls
`pali_signInWithPQ` with one parameter, the challenge object. Use the same
shape for injected Pali and a WalletConnect Sign session. Pairing is not
authorization: the WalletConnect session must grant the exact method, chain
and account. There is no fallback to `personal_sign`, ECDSA or ERC-1271.

## Wallet integration boundary

- `source/shared/pqSignInClient.ts` carries the request. The wallet uses
  `handlePqSignIn` from `source/wallet/pqSignInApproval.ts` after resolving the
  independently attested origin and selected account. For injected requests
  bind the live document. For WalletConnect use the approved topic, namespace,
  origin, current request lifecycle and account; do not trust peer metadata
  as origin attestation. Deny a missing or mismatched origin.
- The wallet must show an explicit sign-in-only review that says it will reveal
  the current account public key to the site. A host must supply its existing
  private custody authorization, not raw signer access to the provider or dapp.
  Keep transport handlers disabled where this host wiring is absent.
- `SYS_PALI_PQ_SIGNIN_V1` is a separate SHRINCS signing context. The worker
  accepts only the stateless `ff` signature of exactly 5,777 bytes for sign-in.
  Signing does not reserve compact leaves or rotate keys.
- The extension accepts the method only for an already-connected, selected
  software-imported SHRINCS payment account in an
  opt-in regtest build. It confirms the full genesis and positive next-block
  SHRINCS payment capability via its registered backend before review and
  again across signing. The popup returns only a consent decision; the
  approved proof stays in the background until the originating request
  receives it. No HD/watch-only, hardware, Sentry, or ECDSA fallback.
- Pali Mobile uses the same contract with an explicitly approved
  WalletConnect method for the selected imported payment account. A successful
  pairing is not enough: the sign-in request must be live and have a
  WalletConnect-verified HTTPS origin matching its session. Set the SDK
  request TTL explicitly to 300 seconds. The wallet enforces the shorter
  signed challenge deadline. A changed grant,
  lock, network, account or expired request retires consent. The isolated
  native worker accepts only the purpose-bound 5,777-byte stateless proof.
- Do not advertise on production networks until the matching native SHRINCS
  account profile and release activation are actually present. Ordinary EVM
  injected account selection does not expose the isolated zkSYS owner;
  the shared verifier can validate an authenticated current-owner commitment
  but does not provide that deployment wiring.

## Challenge and verification

An authenticated backend starts with a randomly generated 32-byte (64
lowercase hex) nonce, held within the unauthenticated web session, and issues
`{version, origin, chainId, genesisHash, address, nonce, issuedAt, expiresAt}`.
Use version `pali-pq-signin-v1`, canonical HTTPS origin, the CAIP-2 chain ID,
the full pinned genesis in display byte order, canonical address, and UTC
Unix seconds with a lifetime of at most five minutes.

The digest is the tagged SHA-256 of UTF-8 JSON for the fixed-order array
`[version, origin, chainId, genesisHash, address, nonce, issuedAt, expiresAt]`.
No application-provided message or digest is signed.

The backend calls `acceptPqSignIn` with its stored challenge, trusted chain-state
reader, dedicated SHRINCS verifier and its own atomic challenge consumption
callback. Never use authority or a network endpoint supplied in the proof.
For native zkSYS, the current owner commitment and rotation must come from
fresh finalized state for the claimed account, and are checked again after
verification. For the development Syscoin output type, the verifier rebuilds
the P2MR address using the full genesis, public key, and pinned Bech32m HRP.
It does not attest that the address still holds any funds. Bind ensuing
sessions to that site, network and account, and keep the proof out of logs.

This proof cannot be used for payments or Sentry owner authentication. Do not
accept a cold Sentry key or a signature from an unrecognized account template.
Native EVM transaction authorization, Bridge transfer authorization and
account migration remain separate interfaces.

For imported accounts with a watch window, the signer reconstructs only the exact
approved address from a locally held root or matching local window entry. It
never signs using an address or derivation path discovered from site input. Use
the address exposed by the connected provider or approved CAIP-10 namespace.
