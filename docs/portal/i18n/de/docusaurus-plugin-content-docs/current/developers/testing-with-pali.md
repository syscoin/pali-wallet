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

Pali lehnt Anfragen von Dapps zum Signieren von EVM-Nachrichten oder EVM-Transaktionen und zum Senden von Aufrufstapeln ab. Wiederholen Sie bei Fehler `4200` die Anfrage nicht und wechseln Sie nicht die Signaturmethode.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
