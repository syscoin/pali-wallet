---
title: Frames und Warnungen zur Wiederherstellung
---

## Frame-Transaktionen

Ein Frame trennt die Autorisierung, die Zahlung der Gebühren und die Ausführung. Pali kann Transaktionsbelege in unterstützten Netzwerken abrufen. Auf öffentlichen Netzwerken kannst du noch keine zkSYS-Frames signieren und Guardian noch nicht einrichten. Guardian und Zahlungsschlüssel verwaltest du ausschließlich in Pali. Dapps können keine Änderungen anfordern.

Um Guthaben von einem alten ECDSA-Konto zu übertragen, nutze Senden in der Wallet auf einem unterstützten Netzwerk. Bestätige die Zieladresse unabhängig und prüfe Netzwerk und Gebühr. Das alte Konto signiert die Übertragung.

## Zahlungsschutz

Deine zkSYS-Adresse und dein Guthaben bleiben erhalten. Zahlungsschutz und Wiederherstellung kannst du getrennt einrichten.

Im Modus **Standard** genügt der Inhaberschlüssel für Zahlungen. Im Modus **Geschützt** brauchst du immer beide Zahlungsschlüssel, auch ohne Wartezeit. Wenn du eine Wartezeit einstellst, setzt du die Zahlung zunächst in die Warteschlange. Danach hast du ab Ende der Wartezeit 7 Tage, um die Zahlung mit beiden Schlüsseln freizugeben.

- **In dieser Wallet** — Wähle einen separaten Schlüssel dieses Kontos oder ein anderes lokales Pali-Konto. Für beide gilt dieselbe Wiederherstellungsphrase.
- **Mit einer anderen Person** — Zeige deinen QR-Code zum Koppeln. Die andere Person wählt in ihrer Pali-Wallet **Für ein anderes Konto freigeben** und scannt den Code. Scanne dann ihre Freigabekarte. Vergleicht Adresse und Schlüssel auf beiden Bildschirmen. Zeige dann den QR-Code für die Einrichtung und scanne die Bestätigung der anderen Person. Du brauchst ihre Mithilfe bei jeder geschützten Zahlung.

In beiden Fällen verlangt Pali zur Bestätigung der Einstellungen eine neue zustandslose SHRINCS-Signatur mit dem Freigabeschlüssel. Diese kostenlose Prüfung gibt keine Zahlung frei, exportiert keine privaten Schlüssel und hinterlegt keinen zusätzlichen Nachweis auf der Blockchain. Die Aktivierung erfolgt in einer separaten Transaktion mit Netzwerkgebühr.

## Optionen für die Wiederherstellung

Wähle ein anderes Pali-Konto, dem du vertraust, oder scanne den QR-Code des Wächters. Der Wächter schlägt neue Schlüssel vor und startet damit die Wiederherstellung.

| Modus | Wer kann nach der Wartezeit in Pali abschließen? | Wer kann sofort ablehnen? |
| --- | --- | --- |
| Standard · Schlüssel erforderlich | Inhaber | Inhaber |
| Standard · Wächter allein | Wächter | Inhaber |
| Geschützt · Schlüssel erforderlich | Einer der beiden Zahlungsschlüssel | Beide Schlüssel |
| Geschützt · Wächter allein | Wächter | Beide Schlüssel |

Bei **Schlüssel erforderlich** ist die Wiederherstellung unmöglich, wenn du alle Zahlungsschlüssel verlierst. Bei **Wächter allein** kann der Wächter die Kontrolle ohne deine Zustimmung übernehmen. Nach der Wartezeit kann jeder diesen Antrag unverändert einreichen, solange er gültig ist.

## Fristen und Notfallsperre

Nach dem Antrag bleiben Zahlungen möglich und vorgemerkte Zahlungen erhalten. Im Standardmodus lassen sich Zahlungen nicht sperren. Wer deinen Inhaberschlüssel stiehlt, kann also weiter Geld ausgeben.

Zuerst läuft die Wartezeit für Zahlungen, sofern eingestellt, danach die für die Wiederherstellung. Zweimal 48 Stunden ergeben 4 Tage. Vergleiche die vorgeschlagenen Schlüssel mit denen der Ziel-Wallet. Schließe die Wiederherstellung im anschließenden Zeitfenster ab. Dabei werden die neuen Schlüssel eingesetzt und die Warteschlange geleert. Ist ein Schlüssel erforderlich, erledigt **Freigeben und wiederherstellen** beides in einer Transaktion. Ein geschütztes Konto behält nach der Wiederherstellung seinen Wächter. Bei einem Standardkonto richtest du die Wiederherstellung erneut ein.

Eine Ablehnung entfernt den Wächter und hebt eine bestehende Sperre auf. Sie muss vor Abschluss der Wiederherstellung wirksam werden.

Im Modus **Geschützt** kann der Wächter Zahlungen in einem separaten Schritt einmalig für 7 Tage sperren. Dadurch wird die Warteschlange geleert. Mit beiden Schlüsseln kannst du den Wächter während der Sperre ersetzen oder entfernen. Die Sperre lässt sich nicht verlängern. Erst wenn du **Sperre erneut aktivieren** mit beiden Schlüsseln bestätigst, steht sie wieder zur Verfügung. Die erneute Aktivierung hebt einen laufenden Wiederherstellungsantrag auf.

Die 7-tägige Sperre und der Wiederherstellungsantrag haben eigene Fristen. Nach der Sperre gelten wieder die üblichen Zahlungsregeln. Läuft der Antrag ab, muss der Wächter einen neuen stellen. In beiden Fällen bleiben deine Schlüssel unverändert und die Sperre wird nicht automatisch wieder verfügbar.

## Guardian-Benachrichtigungen

Die optionalen Benachrichtigungen von Sysnode können verspätet eintreffen. Sysnode kann weder Anträge genehmigen noch Zahlungen sperren oder dein Konto wiederherstellen. Prüfe die Fristen in Pali. Halte deine Wiederherstellungsphrase geheim.
