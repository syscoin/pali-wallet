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

Diese Version lehnt Anfragen von dApps für EVM-Signaturen, Transaktionen und Stapel ab. Wiederhole die Anfrage bei Fehler `4200` nicht und wechsle die Signaturmethode nicht.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
