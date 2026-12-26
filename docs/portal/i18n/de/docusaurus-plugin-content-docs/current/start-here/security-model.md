---
title: Sicherheitsmodell
---

Pali ist eine non-custodial Wallet. Sie gibt keine privaten Schlüssel an dapps weiter. dapps senden Requests an den injizierten Provider, Pali validiert und routet diese Requests, und Benutzer bestätigen sensible Aktionen in der Erweiterungs-UI.

## Kernprinzipien

- **Origin-begrenzte Verbindungen:** Verbindungen werden pro dapp-Host gespeichert.
- **Ein aktiver Account pro dapp:** Eine verbundene Site hat jeweils einen aktiven Account, auch wenn viele Sites verbunden sein können.
- **Serialisierte Freigaben:** Blockierende Requests, die Popups öffnen, werden koordiniert, damit Benutzer nicht unter konkurrierenden Freigaben begraben werden.
- **Netzwerkfamilien-Prüfungen:** EVM-Methoden und UTXO-Methoden sind getrennt. Aufrufe in der falschen Familie sollten als behebbare dapp-Fehler behandelt werden.
- **Provider-Isolation:** Pali injiziert Provider in die Top-Level-Seite. Es injiziert nicht in iframes.

## Was dapps erhalten

dapps erhalten öffentliche Account-Identifikatoren, Provider-Zustand, Signaturen, Transaktions-Hashes und explizite RPC-Ergebnisse. Sie erhalten niemals Seed-Phrasen, private Schlüssel, privates Passkey-Material oder Authenticator-Secrets.

Sichere importierte Schlüssel separat. Die Wiederherstellungsphrase stellt die daraus abgeleiteten Konten wieder her.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
