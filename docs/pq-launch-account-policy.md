# PQ payment account launch policy

## Account creation and recovery

- Create ordinary Syscoin payment accounts from the wallet phrase. Existing keys can be imported; the UI does not offer a second random payment key or a new legacy ECDSA account as an alternative to PQ.
- Preserve existing account records and explicit legacy recovery for moving existing funds. Neither a missing backend response nor inactive PQ rules may silently substitute an ECDSA or an older PQ payment format for a new PQ account.
- A pending account must not show a fundable address or enable sends. Qualify phrase recovery, receive/change discovery and owned-prevout signing on a matched Core, Blockbook, SDK and Pali build with the public `shrincs-sha256-v1` profile active at the next block. A generic P2MR capability does not select a signing suite.

## Compact signing after rotation

A restore has no authority to use a compact slot of the recovered key. Use a stateless proof to spend that key and install a new commitment. Only the device that creates the fresh successor may enroll its compact slots, and only after verifying that exact successor on the canonical chain. The successor's stateless spend must remain recoverable from the phrase and authenticated recovery data. A local journal is not evidence of nonuse on another installation.

Acceptance must demonstrate the same flow from extension and mobile:

1. Recover an already-used wallet without the old device journal. The first signed input uses the `ff` stateless proof, and installs an independently fresh change commitment.
2. Confirm the exact change output and open the successor's first slot. The **next spend of that output** must use the valid compact proof (`fe` for the initial depth-one profile). A successful rotation alone does not pass.
3. Close and reopen the enrolled wallet with the same intact journal. Persist reservations before signing and show that no consumed slot is reclaimed by failure, cancellation, replacement or rollback. Before canonical successor confirmation, or after a disagreement, never enable compact on an unknown key.
4. Restore from the phrase on a second device with no old journal or supplied txid. Find the current change through canonical transaction history, including replaced sends and spent addresses with zero balance. The second device must sign stateless and never use the first device's slots.

The [byte-level acceptance fixture](../scripts/shrincs-dev/p2mr-successor.test.mjs) signs both transactions with the pinned WASM and rederives the current successor on a second simulated device using phrase-derived address history, not a supplied transaction ID. It models canonical observations and journal writes and uses a test-only recovery marker. It does not select a public recovery format, implement wallet enrollment or replace paired Core/Blockbook and device qualification.

## NEVM

NEVM (57 / 5700) is distinct from zkSYS (5757). The public PQ account route needs a matched Sysgeth Frames implementation, exact chain/genesis, native account factory, verifier, and canonical successor receipts. Until those are verified, do not publish a new NEVM PQ receive address, accept a PQ send or signing request there, or substitute ECDSA for that route. The zkSYS fixture is not a NEVM capability signal.
