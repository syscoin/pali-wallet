---
title: Frames and guardian alerts
description: Compare Regular and Protected payments in Pali, see which key can finish a guardian recovery and check when an emergency freeze ends.
---

## Frame transactions

A Frame separates authorization, fee payment and execution. Pali can read receipts on supported networks. Public zkSYS Frame signing and Guardian setup are not available yet. Manage Guardian and spending keys only inside Pali. Dapps cannot request changes.

To move funds from a legacy ECDSA account, use Send in the wallet on a supported network. Verify the destination independently, check the network and review the fee. The old account signs the transfer.

## Spending protection

Your spending rule controls who can pay. Your recovery rule controls who can replace the keys. You choose them separately and keep the same zkSYS address.

**Regular** payments use the owner key. **Protected** payments always need both spending keys, even with zero delay. With a delay, the owner can queue the payment alone. Once the wait ends, use both keys to approve it within 7 days.

Queue **1 SYS to Alice** and only that payment can go through. To change the recipient or amount, cancel with both keys or let the request expire. Queue the new payment to start a fresh wait.

<details>
<summary>“Transaction confirmed” — did I pay?</summary>

Check the action on the receipt. These screens show one test payment in Pali.

<figure className="payment-receipts">
  <figcaption><strong lang="en">Queue · Send</strong> The owner queued the request. Alice has received nothing yet.</figcaption>
  <img src="/img/screens/protected-queued.png" width="410" height="221" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Available → Release by</strong> Both keys must approve the payment between these times. Waiting alone never sends funds.</figcaption>
  <img src="/img/screens/protected-window.png" width="410" height="253" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Send</strong> The payment went through. Check the recipient and amount on this receipt.</figcaption>
  <img src="/img/screens/protected-sent.png" width="410" height="149" alt="" loading="lazy" />
</figure>

Open **Verification details**. On <span lang="en">Queue · Send</span>, use <span lang="en">Release digest</span>. The other value identifies the queue request. Check that every character matches <span lang="en">Queued digest</span> during the wait and <span lang="en">Transaction digest</span> on <span lang="en">Send</span>. If they differ, stop before approving.

</details>

**Lost your approval phone?** With Protected mode and a spending key required for recovery, your guardian proposes two new keys. After the wait, the owner key on your other device can finish recovery at the same address. That key alone cannot send a payment.

[Compare all four settings without connecting a wallet](https://docs.syscoin.org/tools/guardian.html)

- **In this wallet** — Choose a separate key in this account or another local Pali account. They share your recovery phrase.
- **On another device** — Show your pairing QR. On the second device choose **Approve for another account** and scan it. Scan the approval card back on the owner device. Compare the address and key. Then show the setup QR, check the policy on the second device and scan its confirmation back. If someone else holds the key, every protected payment needs their help.

Confirming the settings with the approval key costs no network fee. If you entered an approval account address, Pali also checks its owner’s signature. These checks move no funds. The owner reviews and signs a separate transaction to activate protection.

### Approve in the same wallet

If the payment has a delay, first open **Review queued request** on the owner account. Choose **Check again** if the waiting screen is still open when the delay ends.

Choose **Sign as owner → Review as approver**. Check the amount, recipient and fee again, then choose **Sign and send**. Pali uses the second key you selected during setup. There is no QR scan. If you lock Pali between signatures, reopen Guardian and choose **Continue approval**.

If you paired by QR but the enrolled key is also in this wallet, choose **Spending protection → Choose approval key** and select the matching local account. This changes where you approve. Your enrolled key stays the same.

### Pay from a computer and approve on a phone

1. On your computer, choose **Send → Send from Guardian** for SYS or zkSYS. Check the sending account, recipient, amount and fee. If a delay applies, choose **Sign and queue** and wait. Queuing does not pay the recipient.
2. For a queued payment, open **Review queued request** on your computer. If the waiting screen is still open, choose **Check again**. Once ready, choose **Sign as owner → Show request QR**.
3. On your phone, open **Approve for another account → Continue with saved owner**. Choose **Scan request** for both immediate and queued payments. Keep the animated QR in view until the review opens. Check the details and choose **Sign and send**. You can tap the paired accounts to see both full addresses. The phone submits the payment. Check **Recent transaction** on the computer. There is no return scan.

## Recovery options

The receiving wallet prepares new keys. Your recovery contact checks those keys and starts the request. This role is separate from payment approval.

A contact QR identifies an account. To invite someone, choose **Show guardian invite**. Your contact opens **Recovery → Confirm guardian role**, scans the invitation and reviews the rules. Scan their confirmation back. A protected contact confirms with both keys. For a local contact, confirm each role in Pali. On a paired approval device, open **Help someone else → Confirm guardian role**. Then review and sign the change.

### Choose who will approve after recovery

On the receiving account, choose **Prepare replacement keys**. For a Protected account, choose where the new approval key lives.

- **In this wallet** — Select an account. It shares your recovery phrase. No scan is needed to confirm this key.
- **On another device** — On that device, open **Guardian → Recovery → Recover or freeze an account → Scan recovery card**. Compare the pairing code and confirm the key. Scan the reply on the receiving wallet. Start again if that wallet locks.

Compare the proposal on both devices before sharing it with your guardian. Your existing keys stay active until recovery succeeds. After recovery, connect the approval device **before you queue or send the first payment**. Choose **Approve for another account → Check recovered account**, verify the address and tap **Use this account**.

If you already queued a payment, reconnect from the owner’s wallet. Choose **Spending protection → Choose approval key → Show pairing QR**. On the approval device, choose **Approve for another account → Scan owner invitation** and follow the prompts.

### Who can complete or stop recovery?

If you require a spending key, keep at least one. Losing the owner key in Regular mode or both keys in Protected mode blocks recovery.

<div className="guardian-matrix">

| Action | Regular | Protected |
| --- | --- | --- |
| Finish if a key is required | Owner | Either key |
| Finish with Guardian alone | Guardian | Guardian |
| Stop recovery | Owner | Both keys |

</div>

If you spend while recovery is pending, the signing keys can change. Check which key Pali still lets you use. If Pali says the replacement keys are out of date, let the request expire, then prepare a new proposal on the receiving wallet.

To finish with the approval key on a paired phone, open **Approve for another account → Continue with saved owner → Review recovery**. Verify the replacement keys. Approve only during the window shown. This finishes recovery in one transaction.

**Guardian alone** lets the guardian take control without your approval. During the window, anyone can relay that exact proposal unchanged. No deadline replaces keys automatically.

## Deadlines and emergency freeze

A request leaves spending and queued payments active. Regular accounts cannot freeze spending, so someone with a stolen owner key can still spend.

Any spending delay runs first, then the recovery delay. Check the proposal and the exact deadlines in Pali. Successful recovery installs the new keys and clears the queue. After recovery, Protected accounts keep their guardian. For a Regular account, set up recovery again.

To reopen a recovered account, select the wallet account that received it. Go to **Guardian → Recovery → Recover or freeze an account → Find by address**. Enter the original address, choose **Check address** and then **Open recovered account**.

### Stop a recovery you didn't request

Choose **Guardian → Review recovery → Reject and remove guardian**. Use your owner key for Regular or both spending keys for Protected. You can act immediately, even if spending has a delay. Check that the rejection confirms before recovery opens. Once it opens, whichever action succeeds first decides the outcome. Canceling a payment leaves the recovery request active.

### Can my guardian freeze spending again?

**Only if you allow another freeze.** On a Protected account, your guardian can use **Recovery → Recover or freeze an account → Scan recovery card → Review freeze** to pause spending for 7 days. This clears the queue. The guardian cannot extend the freeze. If there is no recovery request, both spending keys can still use **Review recovery → Remove guardian and unfreeze** or choose **Recovery → Replace guardian**.

The freeze and the recovery request have separate clocks. With both on day 0 and the default delays, you can finish from day 4 until the start of day 11. Spending resumes on day 7 under the same two-key rule. Starting recovery three days after the freeze leaves no overlap. Expiry never replaces keys or restores a used freeze. A successful recovery also leaves the freeze used.

### Allow another freeze

After the freeze ends, choose **Recovery → Rearm freeze**. This requires both spending keys and cancels any pending recovery. Changing guardians or reinstalling the policy also resets the freeze.

1. If a spending delay applies, choose **Sign and queue**. After the delay, open **Review queued request** or tap **Check again** if the waiting screen is open.
2. Choose **Approve rearm as owner**. If both keys are here, choose **Review as approver**. Otherwise, choose **Show request QR**. On the approval device, open **Approve for another account → Continue with saved owner → Account settings → Rearm freeze** and scan the request.
3. Check the account and guardian, then choose **Rearm and send → Check receipt**. Once confirmed, **Recovery** shows **Once for 7 days**.

## Guardian alerts

Optional Sysnode alerts may arrive late. Sysnode cannot approve requests, freeze spending or recover your account. Check deadlines in Pali. Keep your recovery phrase private.
