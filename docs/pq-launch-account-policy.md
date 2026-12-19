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
4. Restore the successor on a second device and spend it without the journal. Restore must find and sign its stateless recovery path, but it must not use the first device's slots.

This account-creation change does not implement compact successor enrollment or public spend qualification.

## Confirm a receiving address

For transfers between networks, use the **destination** Frame address. A site can ask for a [stateless confirmation](frame-message.md) from the selected HD account on a registered network. Confirming the address does not authorize a transfer, grant permission for future signatures or consume a payment slot.

## NEVM

NEVM (57 / 5700) is distinct from zkSYS (5757). The public PQ account route needs a matched Sysgeth Frames implementation, exact chain/genesis, native account factory, verifier, and canonical successor receipts. Until those are verified, do not publish a new NEVM PQ receive address, accept a PQ send or signing request there, or substitute ECDSA for that route. The zkSYS fixture is not a NEVM capability signal.

### Private single-owner payments

Both the wallet and Bridge deployment lists start empty. In a qualified private build, the extension and mobile Send screens can pay SYS on 57 or tSYS on 5700 from the same phrase-backed Frame account the Bridge uses. Its address and balance differ from the ordinary EVM account. Wallet Send accepts only a native amount and recipient, with empty calldata. Enabling it grants no site permission.

Check the Frame address, balance, recipient, maximum fee and owner rotation before signing. An insufficient balance opens a funding view. If the pending and confirmed nonces differ, wait for the pending payment to settle. Each payment uses a stateless SHRINCS signature. A secondary approval policy requires a separate flow and blocks this signer.

Open **Recent Frame payments** in Activity or Send and authenticate to see the last 30 attempts on this device for the selected account and chain. The wallet encrypts the ID, local time and payment details before submitting, then reads the record back. A storage failure stops submission. The journal holds no signed transaction bytes. Locking the wallet preserves the records. Removing the wallet clears them. Restoring the phrase on another device does not restore local records.

Each view checks the current receipt and its position in the canonical block. **Included** can still change before finality. A **Reverted** payment can still incur a fee and rotate the owner key. **Unknown** includes offline reads, an interrupted submission and a receipt that can no longer be verified. Check the ID before sending again. Opening history never resubmits a transaction. NEVM Guardian still requires a separate fee policy and qualification.
