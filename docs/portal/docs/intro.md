---
title: Welcome to Pali
slug: /
---

Pali is a browser extension wallet for people and applications that need both account-based and UTXO-based blockchain access from one security layer.

Connect a site, switch networks and read balances or receipts through `window.ethereum`.

## Choose your path

- **Users** should start with [Getting started](./users/getting-started.md).
- **EVM developers** should start with [Provider discovery](./developers/provider-discovery.md) and [EVM API overview](./evm-api/overview.md).
- **UTXO and Syscoin developers** should start with [UTXO and Syscoin API overview](./utxo-syscoin-api/overview.md).
- [Frames and guardian alerts](./users/frames-and-guardians.md)

## Provider surfaces

| Provider | Chain family | Primary use |
| --- | --- | --- |
| `window.ethereum` | EVM | Account access, permissions and network selection |
| `window.pali` | UTXO / Syscoin | Syscoin UTXO accounts, PSBT signing, xpub/change address workflows, and asset helpers. |

## Important safety model

Pali is intentionally conservative. Dapps connect per host, blocking approvals are serialized, network-type mismatches are handled explicitly, and users approve sensitive actions in the extension UI. Many sites can be connected, but each site has one active connected account at a time.
