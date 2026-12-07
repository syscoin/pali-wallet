---
title: Testen mit Pali
---

Verwenden Sie die Syscoin-Test-dapp für manuelle Integrationstests und Ihre eigenen automatisierten Tests für Anwendungslogik.

## Gehostete Test-dapp

Die Syscoin-Test-dapp wird hier gehostet:

```text
https://syscoin-test-dapp.vercel.app/
```

Sie umfasst `wallet_prepareSmartAccount`, `wallet_sendCalls`, ERC-20-Allowance-Batch-Erzeugung und gängige Wallet-Requests.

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

## Tests für Smart Accounts

1. Verbinden Sie Pali über die Standard-Provider-Auswahl.
2. Erstellen Sie einen Smart Account oder stellen Sie einen vorhandenen wieder her.
3. Stellen Sie das Konto bereit und finanzieren Sie es, falls der Test dies erfordert.
4. Erstellen Sie einen ERC-20-Approve-plus-`transferFrom`-Batch.
5. Senden Sie den Batch mit `wallet_sendCalls`.
6. Prüfen Sie die dekodierten Aufrufe und bestätigen Sie den gesamten Stapel einmal in Pali.
