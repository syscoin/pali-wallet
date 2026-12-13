---
title: EVM-Anfragen
---

Verbinde eine Website, wechsle das Netzwerk und rufe Guthaben oder Belege über `window.ethereum` ab.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Eine verbundene Dapp kann mit `eth_sendRawTransaction` eine bereits signierte Transaktion senden. Pali leitet die signierten Daten an den ausgewählten EVM-Knoten weiter, ohne sie selbst zu signieren. Der Knoten kann die Transaktion ablehnen.

Pali lehnt Anfragen von Dapps zum Signieren von EVM-Nachrichten oder EVM-Transaktionen und zum Senden von Aufrufstapeln ab. Wiederholen Sie bei Fehler `4200` die Anfrage nicht und wechseln Sie nicht die Signaturmethode.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
