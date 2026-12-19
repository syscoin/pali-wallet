---
title: Erste Schritte für Benutzer
---

Pali für EVM, Syscoin und Bitcoin

## Grundeinrichtung

1. Installieren Sie die Pali-Erweiterung.
2. Erstellen Sie eine neue Wallet oder importieren Sie eine vorhandene Seed-Phrase.
3. Legen Sie ein starkes Passwort fest.
4. Sichern Sie Ihre Seed-Phrase offline.
5. Wählen Sie das Netzwerk, das Sie verwenden möchten.
6. Verbinden Sie sich nur mit Dapps, denen Sie vertrauen.

## Einrichtung und Laden

Lassen Sie eine noch nicht abgeschlossene Einrichtung geöffnet und sichtbar. Wenn Sie sie verlassen, ausblenden oder neu laden, werden sensible Eingaben zur Einrichtung gelöscht, und Sie müssen möglicherweise von vorn beginnen. Bewahren Sie die gesicherte Wiederherstellungsphrase auf.

Falls Pali nicht bestätigen kann, dass die Wallet-Erstellung abgeschlossen wurde, lassen Sie die Anwendung neu laden und prüfen Sie die Wallet. Wenn der Entsperrbildschirm erscheint, verwenden Sie das gerade festgelegte Passwort. Gehen Sie bei einer unterbrochenen Antwort nicht davon aus, dass keine Wallet erstellt wurde, und wiederholen Sie die Erstellung nicht sofort.

Bei einem langsamen Vorgang kann Pali Wiederherstellungsoptionen anzeigen, während die Navigation verfügbar bleibt. Sicherheitsrelevante Aktionen warten weiterhin, bis Konto und Netzwerk feststehen. Unter Empfangen werden Adresse, QR-Code und Kopierfunktion vorübergehend ausgeblendet; auch Faucet-Anforderungen müssen warten. Prüfen Sie Konto und Netzwerk erneut, bevor Sie fortfahren.

## Verbindung mit einer Dapp

Wenn eine Website Zugriff anfordert, öffnet Pali ein Verbindungsfenster, das die Website anzeigt und Sie das Konto auswählen lässt. Eine Dapp erhält nur die Adresse des verbundenen Kontos und den freigegebenen Provider-Zustand.

Pali speichert Verbindungen pro Website. Sie können verschiedene Websites mit verschiedenen Konten verbinden, aber jede Website hat jeweils nur ein aktives Konto.

## EVM-Konten

Verbinde eine Website, wechsle das Netzwerk und rufe Guthaben oder Belege über `window.ethereum` ab.

EVM-Dapps können Folgendes anfordern:

- Kontozugriff
- Anfragen zum Beobachten von Token
- Anfragen zum Hinzufügen oder Wechseln einer Chain

Informationen zum Finden und Hinzufügen von Vermögenswerten finden Sie unter [Token-Erkennung und Explorer-APIs](./token-discovery-and-explorer-apis). Die Anleitung behandelt den manuellen Import, unterstützte API-Formate, Netzwerkeinstellungen und die Zugriffsbeschränkungen der Anbieter.

## UTXO-Konten

Verwenden Sie UTXO-Konten für Syscoin UTXO und Bitcoin-artige Transaktionsabläufe. UTXO-Dapps können xpub-bezogene Zustandsdaten, Wechselgeldadressen, PSBT-Signaturen und das Senden von Transaktionen anfordern.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
