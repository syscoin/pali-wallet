---
title: Frames and guardian alerts
---

## Frame transactions

A Frame separates account authorization, fee payment and execution. Pali can read a receipt on a supported network. This release does not offer public Frame signing in Send, injected dapps or WalletConnect.

To move funds from a legacy ECDSA account, use Send in the wallet on a supported network. Verify the destination independently, check the network and review the fee. The old account signs the transfer.

The optional zkSYS Frame recovery contract lets guardians vote from their own accounts. Once enough guardians agree on the same new owner commitment, a delay starts. Recovery can complete only during the following window. It replaces the owner commitment without sending funds.

## Guardian alerts

For an existing account with guardian recovery, Pali can track policy changes and recovery requests on supported networks. Check the account, network, operation and delay on chain. A notification can arrive late.

A request can be pending, completed, canceled or expired. An alert cannot approve or cancel a request. Keep your recovery phrase private.
