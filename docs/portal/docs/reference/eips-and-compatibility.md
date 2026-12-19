---
title: EIPs and compatibility
---

## EVM wallet standards

| Standard | Pali support |
| --- | --- |
| EIP-1193 | Provider request/events/errors through `window.ethereum`. |
| EIP-6963 | Multi-wallet discovery and provider announcement. |
| EIP-1102 | `enable()` is deprecated in favor of account request methods. |
| EIP-1474 | JSON-RPC style error codes for Ethereum RPC. |
| EIP-2255 | Wallet permissions methods. |
| EIP-3085 | `wallet_addEthereumChain`. |
| EIP-3326 | `wallet_switchEthereumChain`. |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |
| EIP-747 | `wallet_watchAsset`. |

## MetaMask compatibility

Pali exposes `window.ethereum` for dapps that expect MetaMask-style behavior. It also marks the provider as MetaMask-compatible for legacy integrations and announces itself through EIP-6963 for modern wallet selection.

## Pali extensions beyond EVM

Pali adds `window.pali` for UTXO/Syscoin flows. These methods are not Ethereum EIPs; they are Pali's browser wallet API for UTXO account state, PSBT signing, Syscoin assets, and Bitcoin-style dapp flows.

## Compatibility caveats

- EVM subscriptions are not supported by the extension provider.
- `wallet_getCallsStatus` and `wallet_showCallsStatus` are implemented per EIP-5792.
- UTXO and EVM network families are separated by provider surface and wallet state.

[Frames and guardian alerts](../users/frames-and-guardians.md)
