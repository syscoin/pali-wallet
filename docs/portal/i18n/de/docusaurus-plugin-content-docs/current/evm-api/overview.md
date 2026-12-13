---
title: EVM API Überblick
---

Pali lehnt Anfragen von Dapps zum Signieren von EVM-Nachrichten oder EVM-Transaktionen und zum Senden von Aufrufstapeln ab. Wiederholen Sie bei Fehler `4200` die Anfrage nicht und wechseln Sie nicht die Signaturmethode.

Palis EVM-Provider wird über `window.ethereum` bereitgestellt und ist mit standardmäßigen dapp-Integrationen im MetaMask-Stil kompatibel.

## Häufige Methoden

| Bereich | Methoden |
| --- | --- |
| Verbinden | `eth_requestAccounts`, `eth_accounts` |
| Netzwerk | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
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
