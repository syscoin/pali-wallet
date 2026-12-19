---
title: Glossar
---

## Account-Familie

Das Wallet-Account-Modell, das von einem Netzwerk verwendet wird. EVM-Accounts sind accountbasiert. Syscoin UTXO- und Bitcoin-artige Accounts sind UTXO-basiert.

## EIP-1193

Die standardmäßige JavaScript-Provider-Schnittstelle, die von Ethereum-Wallets über `provider.request()` verwendet wird.

## EIP-6963

Ein Multi-Wallet-Discovery-Standard, der dapps ermöglicht, Provider zu entdecken, ohne sich nur auf `window.ethereum` zu verlassen.

## PSBT

Partially Signed Bitcoin Transaction. Ein gängiges Format zur Koordination der UTXO-Transaktionssignatur.

## SPT

Syscoin Platform Token, ein Asset auf der Syscoin UTXO-Seite.

## UTXO

Unspent Transaction Output. Das Account-Modell, das von Bitcoin-ähnlichen Chains und Syscoin UTXO verwendet wird.

## WebAuthn

Der Browserstandard hinter Passkeys. Er ermöglicht Benutzern, kryptografische Aktionen über Plattform-Authenticators, Hardware-Schlüssel oder synchronisierte Passkey-Anbieter freizugeben.

## Frame-Transaktionen

Ein Frame trennt die Autorisierung des Kontos, die Gebührenzahlung und die Ausführung. Pali kann Belege in unterstützten Netzwerken abrufen. Diese Version unterstützt auf öffentlichen Netzwerken keine Frame-Signaturen über Senden, den injizierten Anbieter für dApps oder WalletConnect.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
