---
title: Datenschutz und Sicherheit
---

Pali ist darauf ausgelegt, zu minimieren, was dapps ohne explizite Benutzeraktion erfahren können.

## Was Pali nicht offenlegt

Pali legt gegenüber Webseiten keine Seed-Phrasen, privaten Schlüssel, privates Passkey-Material, Wallet-Passwörter oder uneingeschränkten Account-Listen offen.

## Was dapps anfordern können

dapps können öffentliche Account-Adressen, Provider-Zustand, Netzwerkzustand, Signaturen, Transaktionsfreigaben, PSBT-Signatur, Asset-Watch-Freigaben, Chain-Wechsel, Erstellung von Smart Accounts und Batch-Ausführung anfordern.

## Verbindungssicherheit

Verbinden Sie sich nur mit dapps, denen Sie vertrauen. Eine verbundene dapp kann den Account sehen, den Sie für diese Origin freigegeben haben, und zukünftige Aktionen anfordern. Sie können Site-Zugriff in der Wallet widerrufen.

## Öffentliche Blockchain-Daten

Blockchain-Aktivität ist öffentlich. Ihre Adresse, Transaktionshistorie, Token-Freigaben, UTXO-Aktivität, Smart-Account-Deployment und Smart-Account-Aktivität können auf Explorern und Indexern sichtbar sein.

## Netzwerkdienstanbieter

Ausgewählte RPC- und Blockbook-Anbieter erhalten die für deine Aktionen nötigen Kontoadressen und Transaktionsabfragen oder -übermittlungen. UTXO-Kontoabfragen können einen erweiterten öffentlichen Schlüssel (xpub) enthalten. Dienste für Tokensuche, Explorer, Preise, Netzwerkerkennung und Hardware-Unterstützung erhalten je nach Vorgang Anfragen. Diese Endpunkte können auch deine IP-Adresse und Anfragezeitpunkte sehen. Verbundene Dapps erhalten die von dir freigegebenen öffentlichen Konten und autorisierten Signaturen.

## Datenschutz bei Smart Accounts

Module und Ausführungen von Smart Accounts sind öffentlich auf der Blockchain. Wenn eine dapp die Installation eines ECDSA-Eigentümers oder eines Wiederherstellungsmoduls anfordert, prüfe vor der Freigabe die Eigentümeradressen und Wiederherstellungseinstellungen.
