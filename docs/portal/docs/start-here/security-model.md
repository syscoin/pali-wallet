---
title: Security model
---

Pali is a non-custodial wallet. It does not expose private keys to dapps. Dapps send requests to the injected provider, Pali validates and routes those requests, and users approve sensitive actions in the extension UI.

## Core principles

- **Origin-scoped connections:** connections are stored per dapp host.
- **One active account per dapp:** a connected site has one active account at a time, even though many sites may be connected.
- **Serialized approvals:** blocking requests that open popups are coordinated so users are not buried under competing approvals.
- **Network-family checks:** EVM methods and UTXO methods are separated. Wrong-family calls should be handled as recoverable dapp errors.
- **Provider isolation:** Pali injects providers into the top-level page. It does not inject into iframes.

## What dapps receive

Dapps receive public account identifiers, provider state, signatures, transaction hashes, and explicit RPC results. They never receive seed phrases, private keys, passkey private material, or authenticator secrets.

Back up imported keys separately. A recovery phrase restores accounts derived from that phrase.

[Frames and guardian alerts](../users/frames-and-guardians.md)
