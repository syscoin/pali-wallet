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

Auf Ethereum (1) und NEVM (57 oder 5700) kann eine verbundene Website ein gewöhnliches Konto auffordern, eine Transaktion zu senden oder eine Nachricht zu signieren. Prüfe jede Anfrage einzeln. Dieses ECDSA-Verfahren steht auf zkSYS nicht zur Verfügung.

Verwende `eth_sendTransaction` für eine Transaktion, `personal_sign` für eine Nachricht und `eth_signTypedData_v4` für strukturierte Daten. Bestätige die Token-Freigabe und den Transfer über die Bridge jeweils separat.

Eine verbundene Dapp kann mit `eth_sendRawTransaction` eine bereits signierte Transaktion senden. Pali leitet die signierten Daten an den ausgewählten EVM-Knoten weiter, ohne sie selbst zu signieren. Der Knoten kann die Transaktion ablehnen.

Pali unterstützt weder `eth_sign` noch `eth_signTransaction` oder neue Aufrufgruppen über `wallet_sendCalls`. Brich bei Fehler `4200` den Vorgang ab und zeige die Fehlermeldung an.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
