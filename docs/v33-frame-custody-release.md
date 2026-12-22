# Guardian and Frame release gates for zkSYS 5757

**Public Frame signing is off.** [Guardian's network registration](../source/shared/guardianNetworkConfig.ts)
has no approved L2 genesis hash. A custom RPC, chain ID or receipt cannot
enable it. The steps below describe qualification with a matched deployment.

## Spending protection

Select a Pali HD account on built-in zkSYS in the full extension or mobile
app. Open **Settings → Guardian** and check the Frame address. Protection
keeps that address and balance. Review existing token allowances separately.
In **Send**, choose **Send from Guardian** for SYS or the registered zkSYS
token. Unlock Pali, check the Frame address and balance, and review the
editable amount and recipient. Pending approvals or recovery can return
you to the account overview first. The ordinary EVM balance and Max apply
to the EVM account only.

Use Pali itself for Guardian changes. On a registered deployment a site can
request a [single Frame transaction](pq-launch-account-policy.md) from
an eligible phrase-backed HD account by injection or WalletConnect. Pali
declines site transactions from a zkSYS account with a custom validator,
a freeze, a spending approval commitment or an installed recovery module.
Raw submissions, call batches and legacy signatures remain unavailable.

A [Frame message signature](frame-message.md) requires a separate review.
Signing a message spends no funds and leaves the signing key in place.
A receiving signature proves control of the key. Before depositing,
check that the account can initiate a return. Protected accounts cannot
use the website withdrawal flow.

A transfer cannot call the account or its installed recovery contract
directly. Ordinary sends rotate the signing keys automatically.

In **Protect spending**, choose a separate approval key in this account
or another local HD account. Both share the wallet phrase. For independent
custody, use **Show pairing QR**. On a device with its own phrase, select
**Approve for another account** and scan the invitation. Return the approval
card and compare the owner address and key commitment on both screens.
To require a specific external account, enter its zkSYS address before pairing
and again if you restart setup. Its owner and the separate approval key must
both sign the setup confirmation. Leaving it blank pairs by approval key alone.
Use **Confirm protection** on the approval device. Review the account,
approval key, delay, fee limit and recovery settings on both devices. The
approval key signs a fresh, stateless setup challenge. This costs no fee and
uses no compact slot. A saved card alone cannot enable protection. Review and
send the policy transaction separately. Scanning never signs.

If the approval device locks during setup, go to **Approve for another
account → Continue with saved owner → Confirm protection**. Review the
imported request or scan the setup QR again. On the owner device, scan the
confirmation with the camera. The extension can also import an image while
the challenge is active. If the owner device locks, restart setup and
request a new confirmation. An enrollment confirmation is valid only for
the reviewed account and policy. Pali verifies it before the owner signs.
Choosing an approval key on an already protected account reconnects its
current signer. A different key cannot replace it in an edit to fees or delay.
A queued policy change leaves the existing policy active until execution.

A protected payment needs both SHRINCS proofs through `0x0102` and rotates
both keys. With zero delay both sign immediately. Otherwise the owner queues
one digest for a capped fee. No payment occurs then. Both keys can cancel
the pending digest or release the exact call once ready. The request expires
exactly seven days after readiness. L2 inclusion timestamps govern. The
current policy also applies to weakening protection.

For delayed payments, open **Review queued request** on the owner device.
If the waiting screen is open when the delay ends, choose **Check again**.

For local payments choose **Sign as owner → Review as approver → Sign and send**.
After a lock, reopen Guardian and choose **Continue approval**. The enrolled
account supplies its own approval key. No QR scan is needed.

For two-device payments, the owner reviews, signs and chooses **Show request QR**.
On the approval device, choose **Approve for another account**, **Continue
with saved owner**, then **Scan request** for both immediate and queued
payments. Keep the changing codes in view until the review opens. Check the amount, recipient
and fee before choosing **Sign and send**. The approval device submits.
On the owner device, check **Recent transaction** for the result. No scan
back is needed for a payment. **Account settings** groups changes to this
account. **Help someone else** groups actions this account takes as a guardian. Protection setup and guardian invitations
still require a separate confirmation.
Closing a screen does not restore a used signing slot. Request and pairing
codes carry commitments for the next keys. They still contain public account
data and the current openings. Share them only with the intended device.

## Recovery

A Guardian starts a recovery request. Starting one leaves spending active.
In **Compare recovery options**, preview what happens with your account.

- **Regular** uses the owner key to spend or reject recovery. Someone with
  that key can spend during the wait. A Guardian cannot freeze this account.
- **Protected** requires both spending keys to spend or reject recovery.
  The Guardian can separately freeze spending once for seven days.
  This cancels the queued request. Expiry restores normal spending rules.

**Require a spending key** controls who finishes recovery after the wait.
Turn it on to require your owner key on Regular or either spending key on
Protected. Losing all spending keys then makes recovery impossible. Turn it
off to recover after losing all spending keys. Your Guardian can then take
control after the wait if you do nothing.

The clocks run independently. With a two-day spending delay and two-day
recovery delay, a request opens on day four. A freeze started on day zero
ends on day seven. A seven-day recovery window closes on day eleven.
The Guardian cannot extend the freeze. Reinstalling or changing a policy
cancels pending recovery and can rearm the freeze. Both existing spending
keys must approve that change on a Protected account.

### Set up recovery

Choose a different Frame account locally or by QR. Before sharing a Guardian
QR, activate that account with a zkSYS transaction. The Guardian pays for
its own actions. Allow time for any spending delay on that account and for
inclusion on-chain. Sysnode email alerts are optional and can arrive late.

After deploying the module, select **Continue setup** for a first Guardian.
For a replacement, return to **Change guardian** and choose the same account
and timing. Before signing the change, Pali checks the module and reads
both accounts at the same block. A queued change needs confirmation at
release. Deployment alone gives the new Guardian no authority.

For a local Guardian, review **Confirm guardian role**. If it uses two keys,
select the account with its approval key and confirm that role separately.
For a Guardian on another device,
choose **Show guardian invite** on the initiating wallet. The Guardian scans
it under **Recovery → Confirm guardian role**, checks the account and rules,
and shows a signed confirmation for the initiator to scan. If the Guardian
uses two keys, its approver confirms the same invitation too. With both keys
in the guardian wallet, choose **Review with approval key** after the initiator
scans the first confirmation. Review again and let the initiator scan the
second confirmation. A separate approval device can still confirm through
**Approve for another account → Continue with saved owner → Help someone else → Confirm guardian role**.
The initiator can now review and sign under the current spending rules.

These setup confirmations are stateless and only prove control to Pali.
The contract checks the current signing authority. Another client can omit
Pali's confirmation step. Keep the old setup until the change succeeds.

### Replacement approval key

Choose the new owner in the receiving wallet. On Protected accounts, choose
an approval account **In this wallet** or **On another device**. Local
accounts share a phrase. A separate device can use its own phrase.

The receiving wallet checks both new keys with stateless signatures over the
exact proposal and policy. On the second device choose **Guardian → Recovery →
Recover or freeze an account → Scan recovery card**. Scan the invitation
and show the encrypted confirmation. Compare the pairing code and the proposal on
both devices. Keep the receiving wallet open through the return scan.
Locking it discards the one-use decryption key. Start again if interrupted.

The invitation commits to the account, chain, active policy, owner replacement
and a one-use ML-KEM-768 public key. The reply uses AES-256-GCM with the
invitation digest as associated data. It carries the public approval opening,
next commitment and confirmation. Pali keeps the pairing in encrypted storage
and selects it only after both replacements match the account on zkSYS.
No proof or opening is added to the public proposal. These wallet checks
use no fee or compact slot. The Guardian and the contract do not verify them.

### Recover or reject

1. Choose **Prepare replacement keys**. Check the new keys and use
   **Save and share proposal**. Compare the account and proposal with the
   Guardian. The Guardian starts recovery. Spending continues unless frozen.
2. Open **Review recovery** in Pali. The wait includes the account's spending
   delay plus its recovery delay. Check the on-chain opening and expiry times.
   To reject, use the owner key on Regular or both keys on Protected.
   Rejection removes the Guardian and ends any freeze. **Recovery opens**
   and **Recovery expires** apply to the key change. You can reject immediately.
   Act before the window opens to avoid competing transactions.
3. Once the wait ends, confirm the exact replacement before the window closes.
   If a spending key is required, the surviving key finishes recovery in one
   transaction. On a paired approval device use **Approve for another account →
   Continue with saved owner → Review recovery**. No owner signature is needed
   when the approval key is the survivor. If no spending key is required,
   Pali lets the Guardian submit the final transaction. Anyone can relay the
   same approved proposal on-chain, but cannot change the replacement keys.
   Expiry requires a fresh proposal. No deadline moves funds automatically.

Using the account during the wait can advance the signing keys. Pali checks
which key can still approve without reaching a proposed replacement. If it
offers only one key, use that device. If neither can approve, let the request
expire and prepare new keys from the latest account state. Rejection remains
available under the existing rules and removes the Guardian.

Recovery keeps the same address. Protected keeps its two-key spending rules
and Guardian. A used freeze stays spent. Regular removes the Guardian on
success. **Open saved recovery** opens the latest card. For a different
saved proposal, choose **Find by address → Open saved proposal**.

Connect the approval device before the first queue or send. Choose **Approve
for another account → Check recovered account → Use this account** after
verifying the address. The first queue rotates the owner key. If it has
already rotated, pair again with **Spending protection → Choose approval
key → Show pairing QR** on the owner and **Approve for another account →
Scan owner invitation** on the approval device.

## Restore and qualify

The phrase restores HD keys. Pali derives a root per `account/60/5757/<index>`,
then separates each role, generation and rotation. Genesis scopes the RPC
session and receipt journal. Key derivation uses the chain ID and omits
genesis. To reopen a recovered address, select the same HD account that
received control. Choose **Find by address**, enter the original address and
select **Open recovered account**. If the first transaction is unavailable,
scan the public account card. Pali verifies the original account and checks
the current owner key before opening it. On the new approval device, choose
**Approve for another account → Check recovered account → Use this account**.
If the saved pairing is missing or stale, choose **Spending protection →
Choose approval key** and reconnect the installed key.

Only the creating extension or iOS vault with intact history can reserve a
compact slot per HD account, spending role and rotation. Reserve before
signing. Never clone or roll back signing state. Never reuse a slot.
Android and fresh phrase restores sign statelessly. Exact retries resend
saved bytes. An unmatched queue needs dual cancellation or expiry.

Before activation, match genesis, profile marker, factory, account, recovery,
token and tank to the registered Server, zkOS guest and verifier. Exercise
both clients through NEVM 57 settlement. Test prepaid zero-SYS fees, full
SYS fallback, reverts, retry, reorg and restore. SYS transfers need SYS.
Use receipt `frameFeePaid` and `frameFeeAsset` when present. Leave missing
values unknown. An application revert can still charge fees and rotate keys.
