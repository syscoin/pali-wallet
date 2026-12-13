---
title: Privacy and safety
---

Pali is designed to minimize what dapps can learn without explicit user action.

## What Pali does not expose

Pali does not expose seed phrases, private keys, passkey private material, wallet passwords, or unrestricted account lists to web pages.

## Connection safety

Only connect to dapps you trust. A connected dapp can see the account you approved for that origin and can request future actions. You can revoke site access from the wallet.

## Network service providers

Selected RPC and Blockbook providers receive the account addresses and transaction queries or broadcasts needed for your actions. UTXO account queries may include an extended public key (xpub). Token discovery, explorers, pricing, network discovery and hardware-support services receive requests depending on the operation. These endpoints can also see your IP address and request timing. Connected dapps receive the public accounts you approve and any signatures you authorize.

A request can be pending, completed, canceled or expired. An alert cannot approve or cancel a request. Keep your recovery phrase private.
