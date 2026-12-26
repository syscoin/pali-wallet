---
title: Datenschutz und Sicherheit
---

Pali ist darauf ausgelegt, zu minimieren, was dapps ohne explizite Benutzeraktion erfahren können.

## Was Pali nicht offenlegt

Pali legt gegenüber Webseiten keine Seed-Phrasen, privaten Schlüssel, privates Passkey-Material, Wallet-Passwörter oder uneingeschränkten Account-Listen offen.

## Verbindungssicherheit

Verbinden Sie sich nur mit dapps, denen Sie vertrauen. Eine verbundene dapp kann den Account sehen, den Sie für diese Origin freigegeben haben, und zukünftige Aktionen anfordern. Sie können Site-Zugriff in der Wallet widerrufen.

## Netzwerkdienstanbieter

Ausgewählte RPC- und Blockbook-Anbieter erhalten die für deine Aktionen nötigen Kontoadressen und Transaktionsabfragen oder -übermittlungen. UTXO-Kontoabfragen können einen erweiterten öffentlichen Schlüssel (xpub) enthalten. Dienste für Tokensuche, Explorer, Preise, Netzwerkerkennung und Hardware-Unterstützung erhalten je nach Vorgang Anfragen. Diese Endpunkte können auch deine IP-Adresse und Anfragezeitpunkte sehen. Verbundene Dapps erhalten die von dir freigegebenen öffentlichen Konten und autorisierten Signaturen.

Ein Antrag kann ausstehen, abgeschlossen, abgebrochen oder abgelaufen sein. Über eine Meldung lässt sich kein Antrag bestätigen oder abbrechen. Halte deine Wiederherstellungsphrase geheim.
