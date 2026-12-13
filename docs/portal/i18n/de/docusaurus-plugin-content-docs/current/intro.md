---
title: Willkommen bei Pali
slug: /
---

Pali ist eine Browser-Erweiterungs-Wallet für Menschen und Anwendungen, die sowohl accountbasierten als auch UTXO-basierten Blockchain-Zugriff aus einer gemeinsamen Sicherheitsschicht benötigen.

Verbinde eine Website, wechsle das Netzwerk und rufe Guthaben oder Belege über `window.ethereum` ab.

## Wählen Sie Ihren Weg

- **Benutzer** sollten mit [Erste Schritte](./users/getting-started.md) beginnen.
- **EVM-Entwickler** sollten mit [Provider-Discovery](./developers/provider-discovery.md) und [EVM API Überblick](./evm-api/overview.md) beginnen.
- **UTXO- und Syscoin-Entwickler** sollten mit [UTXO und Syscoin API Überblick](./utxo-syscoin-api/overview.md) beginnen.
- [Frames und Warnungen zur Wiederherstellung](./users/frames-and-guardians.md)

## Provider-Oberflächen

| Provider | Chain-Familie | Primäre Verwendung |
| --- | --- | --- |
| `window.ethereum` | EVM | Kontozugriff, Berechtigungen und Netzwerkauswahl |
| `window.pali` | UTXO / Syscoin | Syscoin UTXO-Accounts, PSBT-Signatur, xpub/Wechselgeldadress-Workflows und Asset-Helfer. |

## Wichtiges Sicherheitsmodell

Pali ist bewusst konservativ. dapps verbinden sich pro Host, blockierende Freigaben werden serialisiert, Netzwerktyp-Abweichungen werden explizit behandelt, und Benutzer bestätigen sensible Aktionen in der Erweiterungs-UI. Viele Sites können verbunden sein, aber jede Site hat jeweils nur einen aktiven verbundenen Account.
