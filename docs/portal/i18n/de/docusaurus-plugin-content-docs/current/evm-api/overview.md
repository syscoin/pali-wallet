---
title: EVM API Überblick
---

Auf Ethereum (1) und NEVM (57 oder 5700) kann eine verbundene Website ein gewöhnliches Konto auffordern, eine Transaktion zu senden oder eine Nachricht zu signieren. Prüfe jede Anfrage einzeln. Auf zkSYS (5757 und 57057) lehnt Pali Dapp-Anfragen zum Signieren von Nachrichten oder Transaktionen und zum Weiterleiten signierter Transaktionen ab.

Palis EVM-Provider wird über `window.ethereum` bereitgestellt und ist mit standardmäßigen dapp-Integrationen im MetaMask-Stil kompatibel.

## Häufige Methoden

| Bereich | Methoden |
| --- | --- |
| Verbinden | `eth_requestAccounts`, `eth_accounts` |
| Netzwerk | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Zustimmung des Nutzers | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
| Berechtigungen | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Assets | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Form eines Provider-Requests

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Read-only-RPC-Weiterleitung

Pali leitet viele read-only Ethereum JSON-RPC-Methoden an den aktiven RPC-Provider weiter, einschließlich Block-, Transaktions-, Receipt-, Log-, Fee-, Balance-, Code-, Storage- und Proof-Abfragen.

## Nicht unterstützte Subscriptions

`eth_subscribe` und `eth_unsubscribe` werden vom In-Wallet-Provider nicht unterstützt. Verwenden Sie Ihren eigenen WebSocket-RPC-Provider für subscriptionslastigen Anwendungszustand.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
