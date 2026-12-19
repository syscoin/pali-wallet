---
title: Quirks and limitations
---

This page documents behavior dapps should account for.

## Connections and popups

- Many dapp hosts can be connected.
- Each host has one active connected account at a time.
- Blocking approval popups are serialized and queued.
- Duplicate active popup routes may be rejected.
- Popup spam can be temporarily blocked.

## UTXO and EVM separation

- `window.ethereum` is for EVM.
- `window.pali` is for UTXO/Syscoin.
- Calling a method from the wrong chain family can fail or require a network switch.
- UTXO/EVM switching can disconnect and require reconnecting.

## EIP-5792 status

- `wallet_getCapabilities` is implemented.
- `wallet_getCallsStatus` is implemented; unknown bundle ids fail with error `5730`.
- `wallet_showCallsStatus` is implemented and shows the batch status in a wallet popup.

## Subscriptions

`eth_subscribe` and `eth_unsubscribe` are unsupported. Use a dedicated WebSocket RPC provider for realtime chain subscriptions.

## Iframes

Pali injects providers into top-level pages, not iframes.

[Frames and guardian alerts](../users/frames-and-guardians.md)
