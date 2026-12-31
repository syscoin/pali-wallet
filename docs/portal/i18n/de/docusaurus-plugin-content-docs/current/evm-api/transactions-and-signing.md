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

Auf Ethereum (1) und NEVM (57 oder 5700) kann eine verbundene Website ein gewöhnliches Konto auffordern, eine Transaktion zu senden oder eine Nachricht zu signieren. Prüfe jede Anfrage einzeln. Auf zkSYS (5757 und 57057) können gewöhnliche Konten über Dapps keine Transaktionen signieren oder weiterleiten. Aktivierte Frame-Profile auf 57, 5700 und 5757 unterstützen geprüfte Aufrufe, SIWE und ausgewählte strukturierte Nachrichten. Vor der Bereitstellung des Kontos muss der Signaturprüfer ERC-6492 unterstützen. Verwende danach ERC-1271. Durch die Schlüsselrotation werden noch ausstehende Signaturen ungültig.

Verwende `eth_sendTransaction` für eine Transaktion, `personal_sign` für eine Nachricht und `eth_signTypedData_v4` für strukturierte Daten. Bestätige die Token-Freigabe und den Transfer über die Bridge jeweils separat.

Auf Ethereum und NEVM kann eine verbundene Dapp über `eth_sendRawTransaction` in der Pali-Erweiterung eine bereits signierte Transaktion weiterleiten. Pali fügt keine Signatur hinzu. Der Knoten kann die Transaktion ablehnen.

Pali unterstützt weder `eth_sign` noch `eth_signTransaction`. Verwende [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) nur, wenn das verbundene Frame-Konto Unterstützung für atomare Ausführung meldet. Brich bei Fehler `4200` den Vorgang ab und zeige die Fehlermeldung an.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
