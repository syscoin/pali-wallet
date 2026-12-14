---
title: Frames und Warnungen zur Wiederherstellung
---

## Frame-Transaktionen

Ein Frame trennt die Autorisierung des Kontos, die Gebührenzahlung und die Ausführung. Pali kann Belege in unterstützten Netzwerken abrufen. Diese Version unterstützt auf öffentlichen Netzwerken keine Frame-Signaturen über Senden, den injizierten Anbieter für dApps oder WalletConnect.

Um Guthaben von einem alten ECDSA-Konto zu übertragen, nutze Senden in der Wallet auf einem unterstützten Netzwerk. Bestätige die Zieladresse unabhängig und prüfe Netzwerk und Gebühr. Das alte Konto signiert die Übertragung.

## Geplanter Schutz mit Guardian

Guardian schützt künftig dein zkSYS-Frame-Konto, ohne die Adresse zu ändern. Du kannst für Zahlungen einen zweiten Schlüssel verlangen und eine Wartezeit festlegen. Die Bestätigung des neuen Schlüssels ist kostenlos und überträgt kein Guthaben. Die Aktivierung des Schutzes ist eine separate Transaktion mit Netzwerkgebühr.

Ein von dir gewählter Wächter kann Zahlungen sofort sperren. Die Wiederherstellung ändert die Kontrolle über das Konto, ohne Guthaben zu übertragen. Die Wiederherstellung muss vor Ablauf des Antrags abgeschlossen sein.

- **Zustimmung erforderlich.** Du musst mit einem verbliebenen Zahlungsschlüssel zustimmen. Der Wächter muss außerdem die Wartezeit für die Wiederherstellung abwarten.
- **Zustimmung optional.** Nach der Wartezeit für Zahlungen reicht ein Schlüssel zur Zustimmung. Sind ab Antrag beide Wartezeiten nacheinander verstrichen, kann der Wächter die Wiederherstellung allein abschließen, selbst wenn alle Zahlungsschlüssel verloren sind.

Bei optionaler Zustimmung kannst du den Wächter entfernen und Zahlungen wieder freigeben, sobald die Wartezeit für Zahlungen seit der Sperre abgelaufen ist. Dafür brauchst du den Inhaberschlüssel oder bei aktiviertem Zweitschlüssel beide Schlüssel. Die Entfernung muss vor Abschluss der Wiederherstellung wirksam werden.

Pali schließt die Wiederherstellung über das Konto des Wächters ab. Geht der Wächter nach dem Start offline, kann jedes Konto die Gebühr zahlen und denselben Antrag direkt beim Smart Contract einreichen, sobald alle Bedingungen erfüllt sind und bevor der Antrag abläuft. Wer die Gebühr zahlt, kann die neuen Schlüssel nicht ändern.

## Warnungen der Wächter

Optionale Sysnode-Warnungen können verspätet eintreffen. Sysnode kann weder Anträge genehmigen noch Zahlungen sperren oder dein Konto wiederherstellen. Prüfe Adresse und Fristen in Pali. Halte deine Wiederherstellungsphrase geheim.
