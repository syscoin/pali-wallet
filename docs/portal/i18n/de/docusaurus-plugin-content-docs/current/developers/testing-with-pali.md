---
title: Testen mit Pali
---

Verwenden Sie die Syscoin-Test-dapp für manuelle Integrationstests und Ihre eigenen automatisierten Tests für Anwendungslogik.

## Gehostete Test-dapp

Die Syscoin-Test-dapp wird hier gehostet:

```text
https://syscoin-test-dapp.vercel.app/
```

## Lokale Test-dapp

Wenn Sie unveröffentlichte Änderungen testen müssen:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Lokale Pali-Erweiterung

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Laden Sie anschließend `build/chrome` über die Entwicklerseite für Browser-Erweiterungen.

## EVM-Anfragen

Auf Ethereum (1) und NEVM (57 oder 5700) kann eine verbundene Website ein gewöhnliches Konto auffordern, eine Transaktion zu senden oder eine Nachricht zu signieren. Prüfe jede Anfrage einzeln. Auf zkSYS (5757 und 57057) lehnt Pali Dapp-Anfragen zum Signieren von Nachrichten oder Transaktionen und zum Weiterleiten signierter Transaktionen ab.

Verwende `eth_sendTransaction` für eine Transaktion, `personal_sign` für eine Nachricht und `eth_signTypedData_v4` für strukturierte Daten. Bestätige die Token-Freigabe und den Transfer über die Bridge jeweils separat.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
