---
title: Glossary
---

## Account family

The wallet account model used by a network. EVM accounts are account-based. Syscoin UTXO and Bitcoin-style accounts are UTXO-based.

## EIP-1193

The standard JavaScript provider interface used by Ethereum wallets through `provider.request()`.

## EIP-6963

A multi-wallet discovery standard that lets dapps discover providers without relying only on `window.ethereum`.

## Passkey unlock

Optional local unlock of an enrolled Pali extension installation using a supported authenticator.

## PSBT

Partially Signed Bitcoin Transaction. A common format for coordinating UTXO transaction signing.

## SPT

Syscoin Platform Token, an asset on the Syscoin UTXO side.

## UTXO

Unspent Transaction Output. The account model used by Bitcoin-like chains and Syscoin UTXO.

## WebAuthn

The browser standard behind passkeys. It lets users approve cryptographic actions through platform authenticators, hardware keys, or synced passkey providers.

## Frame transactions

A Frame separates account authorization, fee payment and execution. Pali can read a receipt on a supported network. This release does not offer public Frame signing in Send, injected dapps or WalletConnect.

[Frames and guardian alerts](../users/frames-and-guardians.md)
