# Guardian and Frame release gates for zkSYS 5757

**Public Frame signing is off.** [Guardian's network registration](../source/wallet/guardianNetwork.ts)
has no approved L2 genesis hash. A custom RPC, chain ID or receipt cannot
enable it. The steps below describe qualification with a matched deployment.

## Spending protection

Select a Pali HD account on built-in zkSYS in the full extension or mobile
app. Open **Settings → Guardian** and check the Frame address. Protection
keeps that address and balance. Review existing token allowances separately.
Guardian handles SYS and zkSYS transfers independently of ordinary Send,
legacy migration, dapps, WalletConnect and the private 31337 signer.

In **Protect spending**, choose a separate approval key in this account
or another local HD account. Both share the wallet phrase. For independent
custody, use **Show pairing QR**. On a device with its own phrase, select
**Approve for another account** and scan the invitation. Return the approval
card and compare the owner address and key commitment on both screens.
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
request a new confirmation.

A protected payment needs both SHRINCS proofs through `0x0102` and rotates
both keys. With zero delay both sign immediately. Otherwise the owner queues
one digest for a capped fee. No payment occurs then. Both keys can cancel
the pending digest or release the exact call once ready. The request expires
exactly seven days after readiness. L2 inclusion timestamps govern. The
current policy also applies to weakening protection.

## Recovery

Choose a different Frame account locally or by QR. Before sharing a guardian
QR, activate that account with a zkSYS transaction. The guardian signs and
pays for its own actions in Pali. Its spending delay must be **shorter** than the
execution window. Leave time for inclusion. Alerts can arrive late.

Once deployment confirms, select **Continue setup** for a first guardian.
For a replacement, return to **Change guardian** and choose the same account
and timing. Enable recovery, then verify the installed guardian. Deployment alone grants no authority.
Pali checks the one-guardian CREATE2 address, runtime and membership.
It reads both policies at one canonical block and rechecks before signing.
Refresh and review again if either policy changes.

Enabling recovery leaves spending available. **Freeze** clears the payment
queue and stops spending on inclusion. **Start recovery** also proposes new
keys. A freeze by itself never hands over the account. In Pali, open
**Guardian → Review recovery** to see the current request and deadlines
directly from zkSYS. Sysnode email alerts are optional.

### Who can recover

| Setting | With one spending key | With two spending keys |
| --- | --- | --- |
| Require a spending key | Guardian and owner. Losing the owner key blocks recovery. | Guardian and either key. Keep at least one. |
| Allow guardian-only recovery | The guardian can recover after the wait. The owner can reject. | The guardian can recover after the wait. Both keys are needed to reject. |

**Required consent.** A surviving key approves the exact proposal. Completion
requires both consent and the recovery delay. On a frozen protected account,
both spending keys together can replace the guardian after the longer of
the spending delay and the recovery delay plus execution window. With the
default two-day delays and seven-day window, that is nine days from the
first freeze. A new freeze cannot postpone replacement. The replacement
preserves spending protection. A single-key account needs recovery to thaw.

**Guardian-only recovery.** The spending delay runs first. Once it passes,
a spending key can approve early completion of the exact proposal. Otherwise
the guardian must wait out the recovery delay too. With the defaults, recovery
without a key opens two days after a request on a single-key account or four
days on a protected account. To reject, remove the guardian after the spending
delay measured from the first freeze. This restores spending. Act before
recovery becomes eligible. Once eligible, the first completed action wins.

### Use a new account to recover

In **Recovery → Recover or freeze an account**, use **Find by address** or
scan the original account card if the first transaction is unavailable.
Prepare new keys and compare the proposal on both devices. Have the guardian
start recovery and collect any required consent. Complete it before the
execution window closes. A deadline never moves funds automatically. An
expired proposal leaves spending frozen and requires a fresh proposal.
Pali submits completion from the guardian account. Once the contract's
requirements are met, another fee payer can submit the same proposal to
`execute`. Paying for completion grants no vote or choice of new keys.

Recovery keeps the address and dual protection. Single-key recovery removes
the module. **Open saved recovery** opens the most recent card. To review
a different saved proposal, use **Find by address → Open saved proposal**.
Keep the original card if you replace a proposal. Earlier consent may still
be valid.

## Restore and qualify

The phrase restores HD keys. Pali derives a root per `account/60/5757/<index>`,
then separates each role, generation and rotation. Genesis scopes the RPC
session and receipt journal. Key derivation uses the chain ID and omits
genesis. To reopen a recovered address, select the same HD account that
received control. Choose **Find by address**, enter the original address and
select **Open recovered account**. If the first transaction is unavailable,
scan the public account card. Pali verifies the original account and checks
the current owner key before opening it.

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
