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

## Site transactions

An HTTPS site can request a type-6 transaction from a phrase-backed HD account on a registered deployment. The extension and mobile WalletConnect share the same transaction builder. Pali supports separate profiles for Syscoin NEVM (57), Tanenbaum NEVM (5700), and zkSYS (5757). The default deployment lists are empty pending qualification. The zkSYS testnet (57057) needs its own v33 profile. Selecting a custom RPC does not register a deployment.

1. Connect the wallet on the sending network. Verify the site and approve sharing the Frame address. A new WalletConnect session must show the same address that Pali reviewed. Reconnect after changing profiles.
2. The site can check `wallet_getCapabilities` for that address and chain. The `paliFrame` entry advertises type `0x6`. It does not promise sponsorship or atomic batching.
3. Request one `eth_sendTransaction` call with the approved Frame address as `from`, a `to` address, and optional `chainId`, `value` and `data`. Pali chooses the nonce, gas limits, proof and any deployment or key rotation. NEVM also accepts a current `gasPrice` quote. A website cannot request a raw signature, override the proof or use this path for Guardian policy changes.
4. Review the network, recipient or contract, amount, call data and maximum fee. A zkSYS withdrawal must use the recipient’s NEVM address. Cancel if you cannot verify what the contract will do. Only **Send now** submits a new transaction. A transaction ID by itself does not establish success or finality.

For a direct NEVM deposit to zkSYS, check the destination, receiving address,
refund address and L2 fee budget. Pali shows the native SYS amount or the
token contract, asset ID and raw amount. Check the BridgeHub and router
addresses against the deployment. A decoded request cannot authenticate a
contract. If Pali shows only a generic contract call, cancel and check the
route before signing.

For a direct zkSYS withdrawal, the final claim is a separate transaction on
Syscoin NEVM (57). In **Review zkSYS withdrawal claim**, check the NEVM
recipient and claim amount. The fee payer may be a different account. Pali
shows SYS for the native asset and base units for supported tokens. Compare
the handler and asset router with the deployment before signing. The review
describes the request. Confirm the payout from the finalized NEVM receipt.

Receiving approval proves control of a key. A freeze, custom validator,
spending approval commitment or installed recovery module prevents Pali
from submitting zkSYS website transactions, including withdrawals.

Ordinary site transactions use a stateless SHRINCS signature. Transactions through the registered native bridge follow the NEVM signing rules below. The wallet encrypts the last signed submission for this account and network and reads it back before asking the node to publish it. If the reply is lost, check the original transaction first. Choose **Resubmit** to send the original signed bytes again. Pali keeps the original cap when the same wallet-priced call at the same nonce still fits it, even if the base fee changed. An explicit NEVM gas quote must still be current. If the call changes or the cap no longer covers the base fee, check the new amount and fee before choosing **Replace**. Either transaction could execute. A local record does not transfer to another device with the wallet phrase.

## NEVM

NEVM (57 / 5700) is distinct from zkSYS (5757). The public PQ account route needs a matched Sysgeth Frames implementation, exact chain/genesis, native account factory, verifier, and canonical successor receipts. Until those are verified, do not publish a new NEVM PQ receive address, accept a PQ send or signing request there, or substitute ECDSA for that route. The zkSYS fixture is not a NEVM capability signal.

### Private single-owner payments

Both the wallet and Bridge deployment lists start empty. In a qualified private build, the extension and mobile Send screens can pay SYS on 57 or tSYS on 5700 from the same phrase-backed Frame account the Bridge uses. Its address and balance differ from the ordinary EVM account. Wallet Send accepts only a native amount and recipient, with empty calldata. Enabling it grants no site permission.

Check the Frame address, balance, recipient, maximum fee and owner rotation before signing. An insufficient balance opens a funding view. If the pending and confirmed nonces differ, wait for the pending payment to settle. A secondary approval policy requires a separate flow and blocks this signer.

The first payment uses a 5,777-byte stateless SHRINCS signature. Wallet Send and native Bridge transactions share the same wallet-owned reservation for each signing key. Only the originating wallet can nominate the next key after signing a rotation. Before offering the 548-byte compact signature, Pali checks that the deployed account's commitment, owner rotation and nonce match both the current and finalized NEVM state. Pali checks again on approval and durably reserves the slot before signing. A failed signing attempt consumes the reservation. If the state changes during approval, review the transaction again.

The extension and iOS can reserve compact slots. Android, restored or imported wallets, and wallets without a usable reservation store sign statelessly. So does the originating wallet until its new key is finalized. Keep the signing state on one device. Never clone or roll it back. Generic website transactions and message signatures remain stateless. The Bridge never keeps a counter or chooses a signature type.

Open **Recent Frame payments** in Activity or Send and authenticate to see the last 30 attempts on this device for the selected account and chain. The wallet encrypts the ID, local time and payment details before submitting, then reads the record back. A storage failure stops submission. This activity list holds no signed transaction bytes. A separate encrypted record keeps the last signed transaction for the Frame account on this network. Send, the native Bridge and site submissions share that record. After a lost reply, reopen the same Send or native Bridge request. If the original transaction is still eligible, **Resubmit** shows its saved maximum fee and sends the same bytes after approval, even if the base fee has moved. It uses no new signature. If the cap no longer covers the required fee or you change the request, **Replace** asks you to approve a new transaction at the same nonce. Compare both maximum fees and check the earlier transaction first. Either transaction could be included. Locking the wallet preserves the records. Removing the wallet clears them. Restoring the phrase on another device does not restore local records.

Each view checks the current receipt and its position in the canonical block. **Included** can still change before finality. A **Reverted** payment can still incur a fee and rotate the owner key. **Unknown** includes offline reads, an interrupted submission and a receipt that can no longer be verified. Check the ID before sending again. Opening history never resubmits a transaction. NEVM Guardian still requires a separate fee policy and qualification.
