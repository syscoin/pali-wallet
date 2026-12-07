---
title: Pali smart accounts
---

Pali smart accounts are contract wallets that Pali can create, connect, and operate for the user. The everyday UX can feel like a normal wallet account: review the dapp request, approve with their wallet key, and Pali submits the transaction. Under the hood the account is modular, so authorization and recovery can be upgraded without replacing the account address.

For non-technical users, the important idea is simple:

- **One account address:** the smart account is the address dapps see and funds are held there.
- **Flexible authorization:** a wallet-owned ECDSA key, an SLH-DSA signer, or a composite policy can authorize actions when the required modules and local credentials are available.
- **Better recovery options:** guardian recovery can replace the active validator after a timelock.
- **Batch actions:** multiple contract calls can be approved as one reviewed action.
- **Clear wallet prompts:** Pali shows what a dapp is asking for before creating or changing the account.

## Technical model

The current Pali account design is based on ERC-7579-style modules and ERC-4337-style execution encoding:

- `PaliSmartAccount` is the account contract. It executes calls, validates signatures through installed validator modules, and exposes EIP-1271 signature checks.
- `PaliSmartAccountFactory` derives deterministic account addresses and deploys accounts with initial modules.
- Validator modules decide who can authorize actions. On configured networks, Pali supports ECDSA, SLH-DSA and composite validators, subject to the required deployed modules and local keys or credentials.
- Executor modules add account features that are not ordinary signatures. Pali currently uses a guardian recovery executor.
- Pali stores durable account metadata locally so it can reconstruct deterministic accounts by wallet anchor, account index, chain, factory, and module configuration.

The factory accepts its configured ECDSA and SLH-DSA modules as initial validators. The account installs them in the supplied order and makes the last one active. The extension’s `wallet_prepareSmartAccount` flow deploys with wallet-owned ECDSA so the wallet can authorize the switch to a different authenticator requested by the dapp.

## Two roles: validators sign, guardians recover

ERC-7579 separates module roles, and Pali leans into that separation deliberately:

- **Validators** check signatures for normal account approvals, such as ECDSA signatures, and composite policies.
- **Executors** can execute account actions through an installed module. Pali's guardian module requires the configured guardian threshold and a delay. The guided wallet flow uses it to replace the active validator; the on-chain module is not limited to that UI action.

Guardians are therefore a delayed account authority, not risk-free contacts. A compromised threshold can threaten account control and funds. The current owner can react during the delay, but must get a protective action confirmed before malicious execution. See the [guardian recovery guide](../users/smart-account-validators#guardian-recovery) for setup, **Disable guardian recovery**, and optional email alerts.

## Composite signing policies

The composite validator combines child validators under a threshold, which turns one account into a policy engine:

- **1-of-N** — any of several authenticators can approve.
- **t-of-N** — a quorum must approve. The natural shape for shared treasuries, desks, and team-controlled accounts.
- **N-of-N** — every configured validator must approve. Maximum-assurance accounts.

Pali currently collects locally available builtin child approvals until the configured threshold is met. Nested composites and external or cross-device approval collection are not supported by this wallet version. Guardian recovery remains independent of the active validator policy. See [Smart accounts and validators](../users/smart-account-validators) for the supported policy shapes.

## Validator agility and post-quantum readiness

On configured networks, Pali supports wallet-owned ECDSA, SLH-DSA and composite validators. The relevant on-chain modules must be deployed and the required local keys or credentials available. Replaceable modules also allow later signature schemes to be adopted on the same account address. Changing the validator does not move its funds, history or integrations.

The same agility extends to recovery. The guardian module verifies ECDSA approvals from normal addresses and ERC-1271 approvals from contract accounts. Pali can collect approvals from local key-based guardians and deployed local smart-account guardians it can sign for, including SLH-DSA accounts. The guardian's own policy governs that signature; an external guardian unavailable as a local signing account needs an external approval flow.

## For institutions and teams

When setting up an account for a team:

- Use wallet-owned ECDSA or composite validators when a team, hardware wallet, or controlled owner set must co-authorize actions.
- Use guardian recovery for a delayed replacement path when the active authenticator is lost.
- Keep gas payer accounts funded because the current Pali flow uses wallet-paid deployment and execution.
- Document who controls each validator, who the guardians are, and what the recovery delay means for the user.

The wallet UI is intentionally explicit when a dapp requests an external ECDSA owner. That address can approve future account actions, so Pali shows it separately and requires acknowledgement before continuing.

## Dapp method

Dapps request creation with `wallet_prepareSmartAccount`:

```js
const account = await window.ethereum.request({
  method: 'wallet_prepareSmartAccount',
  params: [
    {
      label: 'Trading account',
    },
  ],
});
```

If no authenticator is supplied, Pali defaults to wallet-owned ECDSA. Dapps may request an ECDSA validator, but Pali distinguishes wallet-owned ECDSA owners from external addresses. External owner addresses are shown explicitly and require an extra user acknowledgement because those addresses can approve future smart-account actions.

## Supported networks

Pali smart accounts work on compatible EVM chains where the Pali smart-account infrastructure exists at the addresses Pali expects. The shipped wallet config includes known deployments, and Pali can also deploy the required infrastructure for the active EVM network from the wallet itself. If the network exposes the canonical CREATE2 deployer, open Pali Settings, go to Advanced, and use **Smart account setup** to deploy the missing factory and module contracts.

| Network | Chain id | Status in this Pali build |
| --- | --- | --- |
| `zkTanenbaum` | `57057` | Configured for the Pali smart-account factory and modules. |
| `zkSYS` | Production config dependent | Intended production target once the factory and module addresses are ready for the production network. |
| Other compatible EVM chains | Chain-specific | Use Pali's in-wallet Smart account setup flow to deploy the required infrastructure when the network has canonical CREATE2 support. |

If a dapp calls `wallet_prepareSmartAccount` before the active chain has the required contracts available to Pali, Pali rejects the request instead of creating local-only metadata.

## User control

The user sees the requesting site, account label, requested authenticator, and any external ECDSA owner addresses before approving. Pali shows deployment, module installation, and confirmation progress before the smart account is connected to the dapp.

<figure>
  <img src="/img/screens/smart-account-create-required.png" alt="Pali reviewing a Smart Account requested by a dapp" />
  <figcaption>Review the requesting site and the account’s approval method before creating the account.</figcaption>
</figure>

## Standards references

Pali smart accounts follow the same standards family described above:

- [ERC-4337 account abstraction](https://eips.ethereum.org/EIPS/eip-4337) for UserOperation-style account execution and gas/payment separation.
- [ERC-7579 modular smart accounts](https://eips.ethereum.org/EIPS/eip-7579) for validator and executor module roles.
- [ERC-1271 contract signature validation](https://eips.ethereum.org/EIPS/eip-1271) for smart-account signatures and contract-account guardians.
