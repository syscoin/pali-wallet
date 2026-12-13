---
title: EIP-5792
---

Mit einer vorhandenen Stapel-ID kannst du `wallet_getCallsStatus` abfragen oder `wallet_showCallsStatus` öffnen. Die Wallet meldet keine Unterstützung für neue Stapel oder atomare Ausführung.

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

Pali lehnt Anfragen von Dapps zum Signieren von EVM-Nachrichten oder EVM-Transaktionen und zum Senden von Aufrufstapeln ab. Wiederholen Sie bei Fehler `4200` die Anfrage nicht und wechseln Sie nicht die Signaturmethode.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
