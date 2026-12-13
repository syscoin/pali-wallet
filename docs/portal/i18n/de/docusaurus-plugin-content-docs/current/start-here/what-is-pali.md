---
title: Was ist Pali?
---

Verbinde eine Website, wechsle das Netzwerk und rufe Guthaben oder Belege über `window.ethereum` ab.

## Was Pali anders macht

Die meisten Browser-Wallets stellen nur einen EVM-Provider bereit. Pali stellt zwei komplementäre Oberflächen bereit:

- `window.ethereum` für EVM-dapps, bewusst kompatibel mit gängigen MetaMask-Flows.
- `window.pali` für Syscoin UTXO und Bitcoin-artige Flows.

Dadurch kann eine dapp Erlebnisse entwickeln, die accountbasierte und UTXO-basierte Chains verbinden, ohne Benutzer zur Installation verschiedener Wallets aufzufordern.

- **Schnelle Lesezugriffe mit robusten Fallbacks.** Wenn Pali viele EVM-Contract-Reads benötigt, versucht es zuerst Multicall3 `aggregate3`: ein On-Chain-`eth_call`, eine Same-Block-Ansicht und isolierte Fehler pro Call. Wenn Multicall3 nicht deployed ist oder der RPC den Call ablehnt, fällt Pali auf JSON-RPC-Batching zurück; wenn Batching nicht verfügbar ist, fällt es erneut auf einzelne Calls zurück. So bleibt die UI auf modernen Chains schnell, ohne auf einfachen RPC-Providern zu brechen.
- **Zwei Chain-Familien in einer Wallet.** Pali stellt das MetaMask-kompatible `window.ethereum` für EVM-dapps und `window.pali` für Syscoin-UTXO- und Bitcoin-artige Flows bereit. Eine dapp kann mit accountbasierten Assets, UTXOs, PSBTs und xpubs aus einer Erweiterung arbeiten, statt Benutzer zu separaten Wallets zu schicken.

## Kompatibilität auf einen Blick

| Fähigkeit | Unterstützte Oberfläche |
| --- | --- |
| EIP-1193-Provider-Requests | `window.ethereum` |
| EIP-6963-Wallet-Discovery | `window.ethereum`-Provider-Ankündigung |
| Account-Berechtigungen | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| UTXO-Account- und xpub-Zustand | `window.pali` und `sys_*`-Methoden |
| PSBT-Signatur und Broadcast | `sys_sign`, `sys_signAndSend` |

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
