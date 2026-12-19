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

Pali unterstützt weder `eth_sign` noch `eth_signTransaction` oder neue Aufrufgruppen über `wallet_sendCalls`. Brich bei Fehler `4200` den Vorgang ab und zeige die Fehlermeldung an.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
