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

| Mode | If you lose a key | Who can stop recovery |
| --- | --- | --- |
| Regular · Key required | You need the owner key to finish. Losing it blocks recovery. | Owner |
| Regular · Guardian alone | Your guardian can finish if you lose your owner key. | Owner |
| Protected · Key required | You can finish with either key. Losing both blocks recovery. | Both spending keys together |
| Protected · Guardian alone | Your guardian can finish if you lose both keys. | Both spending keys together |

To finish with the approval key on a paired phone, open **Approve for another account → Continue with saved owner → Review recovery**. Verify the replacement keys. Approve only during the window shown. This finishes recovery in one transaction.

**Guardian alone** lets the guardian take control without your approval. During the window, anyone can relay that exact proposal unchanged. No deadline replaces keys automatically.

## Deadlines and emergency freeze

A request leaves spending and queued payments active. Regular accounts cannot freeze spending, so someone with a stolen owner key can still spend.

Any spending delay runs first, then the recovery delay. Two 48-hour delays add up to 4 days. Finish during the recovery window that follows. Successful recovery installs the new keys and clears the queue. After recovery, protected accounts keep their guardian. For a regular account, set up recovery again.

Rejecting removes the guardian and lifts any freeze. The rejection must take effect before recovery completes.

On a **Protected** account, the guardian can separately freeze spending once for 7 days. This clears the queue. Both keys together can replace or remove the guardian during the freeze. The freeze cannot be extended. To use it again, choose **Rearm freeze** and authorize it with both keys. Rearming cancels any pending recovery request.

The 7-day freeze and the recovery request have separate deadlines. When the freeze ends, normal spending rules resume. If the request expires, the guardian must submit a new one. Neither deadline changes your keys or restores a used freeze.

## Guardian alerts

Optional Sysnode alerts may arrive late. Sysnode cannot approve requests, freeze spending or recover your account. Check deadlines in Pali. Keep your recovery phrase private.
