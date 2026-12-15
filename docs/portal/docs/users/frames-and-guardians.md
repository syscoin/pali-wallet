---
title: Frames and guardian alerts
---

## Frame transactions

A Frame separates authorization, fee payment and execution. Pali can read receipts on supported networks. Public zkSYS Frame signing and Guardian setup are not available yet. Manage Guardian and spending keys only inside Pali. Dapps cannot request changes.

To move funds from a legacy ECDSA account, use Send in the wallet on a supported network. Verify the destination independently, check the network and review the fee. The old account signs the transfer.

## Spending protection

You keep the same zkSYS address and balance. You can set up spending protection and recovery separately.

**Regular** payments use the owner key. **Protected** payments always need both spending keys, even with zero delay. If you set a delay, queue the payment first. Once the wait ends, use both keys to approve it within 7 days.

- **In this wallet** — Choose a separate key in this account or another local Pali account. They share your recovery phrase.
- **Another person** — Show your pairing QR. They select **Approve for another account** in their Pali wallet and scan it. Scan their approval card in return. Compare the address and key on both screens. Then show the setup QR and scan their confirmation. You’ll need their help for every protected payment.

Pali requires the approval key to sign the exact settings with a fresh stateless SHRINCS signature, locally or by QR. This free check authorizes no payment, exports no private key and adds no extra proof on-chain. Activating protection is a separate transaction with a network fee.

## Recovery options

Choose another trusted Pali account or scan the guardian’s QR. The guardian starts recovery by proposing new keys.

| Mode | Who can finish in Pali after the wait | Who can reject immediately |
| --- | --- | --- |
| Regular · Key required | Owner | Owner |
| Regular · Guardian alone | Guardian | Owner |
| Protected · Key required | Either spending key | Both keys |
| Protected · Guardian alone | Guardian | Both keys |

**Key required** blocks recovery if you lose every spending key. **Guardian alone** lets the guardian take control without your approval. Once the wait ends, anyone can submit that exact request unchanged before it expires.

## Deadlines and emergency freeze

A request leaves spending and queued payments active. Regular accounts cannot freeze spending, so someone with a stolen owner key can still spend.

Any spending delay runs first, then the recovery delay. Two 48-hour delays add up to 4 days. Check that the proposed keys match those in the receiving wallet. Finish within the recovery window that follows. Recovery installs the new keys and clears the queue. If a key is required, **Approve and recover** does both in one transaction. After recovery, protected accounts keep their guardian. For a regular account, set up recovery again.

Rejecting removes the guardian and lifts any freeze. The rejection must take effect before recovery completes.

On a **Protected** account, the guardian can separately freeze spending once for 7 days. This clears the queue. Both keys together can replace or remove the guardian during the freeze. The freeze cannot be extended. To use it again, choose **Rearm freeze** and authorize it with both keys. Rearming cancels any pending recovery request.

The 7-day freeze and the recovery request have separate deadlines. When the freeze ends, normal spending rules resume. If the request expires, the guardian must submit a new one. Neither deadline changes your keys or restores a used freeze.

## Guardian alerts

Optional Sysnode alerts may arrive late. Sysnode cannot approve requests, freeze spending or recover your account. Check deadlines in Pali. Keep your recovery phrase private.
