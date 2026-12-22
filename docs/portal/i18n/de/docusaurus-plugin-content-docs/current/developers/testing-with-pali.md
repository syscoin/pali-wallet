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

Nutze ein normales Konto auf Ethereum (1) oder NEVM (57 oder 5700). Um von Ethereum Sepolia (11155111) zu senden, füge zuerst das Testnetz aus der Netzwerkliste hinzu.

Auf beiden zkSYS-Netzen können normale ECDSA-Konten keine Transaktionen über Dapps senden. Frame-Signaturen für Websites sind noch nicht öffentlich freigeschaltet. Auf 5757 können konfigurierte Websites bei geeigneten Frame-Konten über die Standardmethoden Signaturen und Überweisungen anfordern. Auf 57057 gibt es keinen Signer für Websites.

Verwende `eth_sendTransaction` für eine Transaktion, `personal_sign` für eine Nachricht und `eth_signTypedData_v4` für strukturierte Daten. Bestätige die Token-Freigabe und den Transfer über die Bridge jeweils separat.

Bei Tests auf Mobilgeräten erlaubt die Empfangsberechtigung für NEVM (5700) nur die Prüfung und Bestätigung der Empfangsadresse. Sie erlaubt weder Ausgaben noch einen Wechsel der ausgewählten Quelle. Ohne diese Berechtigung gib die separate Empfangsadresse manuell ein und prüfe sie.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
