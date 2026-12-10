# Staged c4 cold-collateral withdrawal

This is an **offline package**, not a wallet feature toggle or a deployment.
Neither Pali host currently supplies the qualified cold custody/attempt-storage
ports. Core #644's dedicated verifier is dormant, and Core #645 does not route
funded/rollover providers to the new output. Do not add a Withdraw button or
reuse Release Protection to get around those gates.

The review owns one fixed native input/outpoint, one user-selected recipient,
and an exact fee under the wallet's current maximum. A single acknowledgment is bound to the private review and
does not grant any general coin-selection exception. The cold leaf is rebuilt
against the original bootstrap authority and the wallet-owned indexed prevout.
No live registration lookup is needed, so a stopped/removed node does not
require a new owner or proTx record. The callback must durably record the exact
signed bytes before submission. Neither ACK nor timeout changes reservations.
An unresolved attempt blocks a new withdrawal. Only matching chain evidence
should reconcile it; a transport retry may reuse exactly the same signed bytes.

Run in the candidate wallet checkout with its reviewed SDK package installed:

```sh
RUSTUP_TOOLCHAIN=1.97.1 sh scripts/shrincs-dev/build.sh \
  scripts/shrincs-dev/cold-withdrawal-worker.rs /tmp/pali-cold-test.wasm
PALI_COLD_WASM=/tmp/pali-cold-test.wasm node --test \
  scripts/shrincs-dev/cold-withdrawal.test.mjs
```

The pinned SDK reconstruction and built WASM reproduce Core #644's exact digest
and stateless signature. The synthetic full-parent test uses that same signer
to produce an ordinary one-input transaction under c4 for the selected
outpoint. It does not turn on Core admission or send anything over a network.

Before wallet wiring: agree the exact cold capability fields with Core and
Blockbook (the candidate reader explicitly requires
`shrincsColdCollateralActive` and
`coldCollateralSignatureSuite=shrincs-sha256-cold-v1`; no existing backend
advertises these), qualify funded and external registration plus rollover,
provide a versioned local cold-key recovery descriptor and private signer port,
provide durable CAS/pending reconciliation, validate Android/iOS and extension
end-to-end against a matched enabled private candidate. The existing c2 backup
signer is not a c4 signer. Existing release remains local protection only.

The qualification above assumes the wallet had saved/register-linked the
original reservation. Restore or import of a previously unlinked/stopped
node is a distinct missing path: reconstruct its role-separated cold
descriptor and exact reservation from trusted local recovery/funding evidence,
never from the service's current registry. A native host must provide bounded
streaming reads; a buffered-only transport fails closed in this candidate.
