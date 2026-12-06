---
title: Glossar
---

## Account-Familie

Das Wallet-Account-Modell, das von einem Netzwerk verwendet wird. EVM-Accounts sind accountbasiert. Syscoin UTXO- und Bitcoin-artige Accounts sind UTXO-basiert.

## EIP-1193

Die standardmäßige JavaScript-Provider-Schnittstelle, die von Ethereum-Wallets über `provider.request()` verwendet wird.

## EIP-6963

Ein Multi-Wallet-Discovery-Standard, der dapps ermöglicht, Provider zu entdecken, ohne sich nur auf `window.ethereum` zu verlassen.

## Smart Accounts

Smart Accounts verwenden ECDSA, SLH-DSA oder eine Kombination installierter Validatoren mit einer festgelegten Freigabeschwelle.

## PSBT

Partially Signed Bitcoin Transaction. Ein gängiges Format zur Koordination der UTXO-Transaktionssignatur.

## Sponsor-Service

Ein von einer Institution betriebener Service, der Gas-Sponsoring, Relay-Unterstützung oder erforderliche Co-Autorisierung für Smart-Account-Ausführung bereitstellen kann.

## SPT

Syscoin Platform Token, ein Asset auf der Syscoin UTXO-Seite.

## UTXO

Unspent Transaction Output. Das Account-Modell, das von Bitcoin-ähnlichen Chains und Syscoin UTXO verwendet wird.

## WebAuthn

Der Browserstandard hinter Passkeys. Er ermöglicht Benutzern, kryptografische Aktionen über Plattform-Authenticators, Hardware-Schlüssel oder synchronisierte Passkey-Anbieter freizugeben.

## SLH-DSA

Der lokale Signierer verwendet **SLH-DSA-SHA2-128-24**, ein experimentelles Profil mit begrenzter Signaturzahl aus dem ersten Entwurf von [NIST SP 800-230](https://csrc.nist.gov/pubs/sp/800/230/ipd). Es ist kein in FIPS 205 für allgemeine Verwendung zugelassener Parametersatz.
