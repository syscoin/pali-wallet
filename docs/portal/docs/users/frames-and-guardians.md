---
title: Frames and guardian alerts
---

## Frame transactions

A Frame separates account authorization, fee payment and execution. Pali can read a receipt on a supported network. This release does not offer public Frame signing in Send, injected dapps or WalletConnect.

To move funds from a legacy ECDSA account, use Send in the wallet on a supported network. Verify the destination independently, check the network and review the fee. The old account signs the transfer.

## Planned Guardian protection

With Guardian, you’ll keep the same zkSYS Frame account and address. You can require two keys for payments and set a spending delay. Confirming the second key is free and moves no funds. Enabling protection is a separate transaction with a network fee.

Your chosen guardian can freeze spending immediately. Recovery changes who controls the account without moving its funds. Recovery must finish before the request expires.

- **Consent required.** The guardian needs approval from one remaining spending key and must wait for the recovery delay to end.
- **Consent optional.** One key can approve after the spending delay. Without approval, the guardian can finish alone after both delays run in sequence from the request, even if you’ve lost every spending key.

With optional consent, you can remove the guardian and unfreeze spending after the spending delay, measured from the freeze. Removal requires your owner key or both keys if you enabled two. It must take effect before recovery completes.

Pali uses the guardian’s account to complete recovery. If the guardian goes offline after starting it, any account can pay the fee and submit the same request directly to the contract once all conditions are met and before it expires. The payer cannot change the new keys.

## Guardian alerts

Optional Sysnode alerts may arrive late. Sysnode cannot approve requests, freeze spending or recover your account. Check the address and deadlines in Pali. Keep your recovery phrase private.
