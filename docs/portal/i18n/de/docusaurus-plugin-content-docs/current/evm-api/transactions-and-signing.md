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

Diese Version lehnt Anfragen von dApps für EVM-Signaturen, Transaktionen und Stapel ab. Wiederhole die Anfrage bei Fehler `4200` nicht und wechsle die Signaturmethode nicht.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
