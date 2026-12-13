---
title: What is Pali?
---

Connect a site, switch networks and read balances or receipts through `window.ethereum`.

## What makes Pali different

Most browser wallets expose only an EVM provider. Pali exposes two complementary surfaces:

- `window.ethereum` for EVM dapps, intentionally compatible with common MetaMask flows.
- `window.pali` for Syscoin UTXO and Bitcoin-style flows.

This lets a dapp build experiences that cross account-based and UTXO-based chains without asking users to install different wallets.

- **Fast reads with graceful fallbacks.** When Pali needs many EVM contract reads, it first tries Multicall3 `aggregate3`: one on-chain `eth_call`, one same-block view, and per-call failure isolation. If Multicall3 is not deployed or the RPC rejects it, Pali falls back to JSON-RPC batching; if batching is not available, it falls back again to individual calls. That keeps the UI fast on modern chains without breaking on basic RPC providers.
- **Two chain families in one wallet.** Pali exposes MetaMask-compatible `window.ethereum` for EVM dapps and `window.pali` for Syscoin UTXO / Bitcoin-style flows. A dapp can work with account-based assets, UTXOs, PSBTs, and xpubs from one extension instead of sending users to separate wallets.

## Compatibility at a glance

| Capability | Supported surface |
| --- | --- |
| EIP-1193 provider requests | `window.ethereum` |
| EIP-6963 wallet discovery | `window.ethereum` provider announcement |
| Account permissions | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| UTXO account and xpub state | `window.pali` and `sys_*` methods |
| PSBT signing and broadcast | `sys_sign`, `sys_signAndSend` |

[Frames and guardian alerts](../users/frames-and-guardians.md)
