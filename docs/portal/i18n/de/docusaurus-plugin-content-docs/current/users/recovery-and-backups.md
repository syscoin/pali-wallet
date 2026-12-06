---
title: Wiederherstellung und Backups
---

Backups sind wichtig, weil Pali nicht verwahrend ist. Die Wallet kann eine Seed-Phrase, ein Passwort, einen privaten Schlüssel oder das Geheimnis eines Passkey-Authenticators nicht für Sie wiederherstellen.

## Seed-Phrase-Backup

Schreiben Sie die Seed-Phrase Ihrer Wallet auf und bewahren Sie sie offline auf. Jeder, der die Seed-Phrase besitzt, kann die daraus abgeleiteten Konten kontrollieren.

## Passwort zum Entsperren

Die Option **Ein merkbares Passwort vorschlagen** erzeugt ein Passwort zum Entsperren, nicht Ihre geheime Wiederherstellungsphrase. Speichern Sie es in Ihrem Passwortmanager.

## Backups privater Notizen

Sichere vor Wiederherstellung, Entfernen, Löschen oder Austausch einer Wallet jede private Notiz separat, solange die Wallet entsperrt ist und du ihr Passwort noch kennst. Wähle unter Privatsphäre für jede gespeicherte Notiz **Für Backup anzeigen** und halte das Backup geheim: Wer es besitzt, kann auszahlen. Die Wiederherstellungsphrase erzeugt zufällig erzeugte Notizen nicht erneut, und die Wiederherstellung löscht die gespeicherten privaten Notizen. Ist das Passwort bereits vergessen, kannst du die alten verschlüsselten Notizen vor der Wiederherstellung in Pali nicht mehr anzeigen und neu sichern.

## Wenn Sie das Passwort vergessen

Wählen Sie auf dem gesperrten Bildschirm **Passwort vergessen? Mit Seed wiederherstellen**, geben Sie die geheime Wiederherstellungsphrase dieser Wallet ein und legen Sie ein neues Passwort fest. Das alte Passwort wird nicht benötigt. Eine andere Phrase wird abgelehnt, bevor die Wallet zurückgesetzt wird.

Der aktuelle Ablauf erstellt das erste vom Seed abgeleitete HD-Konto neu. Fügen Sie weitere vom Seed abgeleitete Konten in der ursprünglichen Ableitungsreihenfolge erneut hinzu. Die Wiederherstellung bewegt Ihr Guthaben nicht.

Ihr Seed kann separat importierte Schlüssel, die mit dem vergessenen Passwort verschlüsselt wurden, nicht entschlüsseln; bewahren Sie deren eigene Sicherungen auf. Verbinden Sie Hardware-Wallets erneut. Benutzerdefinierte Einstellungen und die Smart-Account-Einrichtung benötigen eigene Aufzeichnungen oder Sicherungen und sind durch die Seed-Wiederherstellung allein nicht gewährleistet.

Wenn die Wiederherstellung fehlschlägt, prüfen Sie Ihre Phrase und versuchen Sie es erneut. Wenn der Fehler weiterhin auftritt, starten Sie Ihren Browser neu. Löschen Sie niemals gespeicherte Wallet-Daten, um einen Betriebsfehler zu umgehen.

## Lokales Entsperren mit Passkey

Ein nicht verfügbarer Browserdienst, ein Speicherproblem oder eine nicht unterstützte Kryptografiefunktion kann das Entsperren verhindern, ohne dass Ihr Passwort falsch ist. Lesen Sie die Fehlermeldung, stellen Sie den erforderlichen Dienst oder die Verbindung wieder her und versuchen Sie erneut, die Wallet zu entsperren. Löschen oder importieren Sie die Wallet nicht erneut, um einen Betriebsfehler zu umgehen. Betriebsfehler zählen nicht als fehlgeschlagene Passwortversuche.

Nach dem Festlegen eines Passworts können Sie die Pali-Erweiterung auf diesem Gerät mit einem Passkey entsperren. Für eine Wiederherstellung auf einem anderen Gerät benötigen Sie Ihre Wiederherstellungsphrase und separate Sicherungen für importierte Schlüssel und private Notizen.

## Smart Accounts wiederherstellen

Wenn Sie die Gesamtzahl der Signaturen eines wiederhergestellten SLH-DSA-Schlüssels nicht überprüfen können, [wechseln Sie zu einem neuen Schlüssel](./post-quantum-signer), bevor Sie wieder reguläre Signaturen mit SLH-DSA erstellen.

Die Wiederherstellung von Pali Smart Accounts hängt von den installierten Modulen ab. Ein Guardian-Recovery-Modul kann den aktiven Validator nach der konfigurierten Zeitsperre ersetzen, wenn die erforderliche Anzahl von Guardians die Wiederherstellungsabsicht signiert. Der Wiederherstellungsablauf kann:

1. Deterministische Pali-Kontodatensätze aus Wallet-Metadaten rekonstruieren.
2. Guardian-Recovery verwenden, wenn der aktive Validator ersetzt werden muss.
3. Konten überspringen, die bereits in der Wallet vorhanden sind.
4. Wiederherstellbare Konten mit Hinweisen zu Guthaben und Aktivitäten anzeigen, soweit verfügbar.
5. Die vom Nutzer ausgewählten Konten importieren.

## Dapp-Erstellung und Wallet-Wiederherstellung

Wenn eine Dapp `wallet_prepareSmartAccount` aufruft, erstellt Pali einen Smart Account und speichert dauerhafte Metadaten lokal, nachdem das Deployment und die gegebenenfalls angeforderte Validator-Einrichtung abgeschlossen sind.

Existiert ein Smart Account on-chain, fehlt aber lokal, verwenden Sie die Wallet-Wiederherstellung von Pali. Pali überspringt bereits lokal vorhandene Konten und lässt den Nutzer auswählen, welche übrigen Konten importiert werden sollen.

:::tip Aktuelle Anleitung zu Guardian-Recovery

Die [vollständige Anleitung](./smart-account-validators#guardian-recovery-guide) beschreibt Einrichtung, Start, Abschluss und **Disable guardian recovery**. Neue Richtlinien bieten 3 oder 7 Tage Wartezeit; 10 Minuten sind nur für bekannte Testnetze vorgesehen. Bestätigtes Deaktivieren erfordert die aktuelle Freigabemethode und Gas, verwirft ausstehende Wiederherstellungen und entfernt diesen Wiederherstellungsweg, macht aber keine abgeschlossene Wiederherstellung rückgängig. Bei unklarem Transaktionsstatus zuerst On-Chain prüfen.

Für optionale E-Mail-Hinweise durch den externen Dienst Sysnode melden Sie sich mit einer verifizierten E-Mail-Adresse bei [Sysnode-Konto → Wiederherstellungshinweise](https://sysnode.info/account#recovery-alerts) an, verbinden den bereitgestellten Smart Account und bestätigen die Wallet-Signatur. Ihre Signaturschlüssel bleiben in der Wallet. E-Mails können keine Wiederherstellung abbrechen.

E-Mail-Hinweise können verspätet eintreffen oder ausbleiben. Sie können den Wiederherstellungsstatus direkt in Pali prüfen.

:::

## Ansichten zur Wiederherstellung

Diese Bildschirmfotos zeigen die englische Oberfläche und Beispielkonten. Bezeichnungen und Netzwerke können in Ihrer Wallet abweichen.

### Einen Guardian auswählen

<figure>
  <a className="pali-media-link" href="/img/screens/settings-smart-account-recover.png" target="_blank" rel="noreferrer">
    <img src="/img/screens/settings-smart-account-recover.png" alt="Guardian-Adresse und Auswahl der Wiederherstellungswartezeit in Pali" />
  </a>
  <figcaption>Wählen Sie die Guardian-Adresse und die Wartezeit, bevor Sie die Einrichtung bestätigen. Die gezeigte 10-Minuten-Option gilt für Testnetze; neue Produktionsrichtlinien bieten 3 oder 7 Tage.</figcaption>
</figure>

### Entfernen der Wiederherstellung prüfen

<figure>
  <a className="pali-media-link" href="/img/screens/guardian-recovery-disable.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/guardian-recovery-disable.png" alt="Pali-Bestätigung zum Deaktivieren der Guardian-Recovery" />
  </a>
  <figcaption>Prüfen Sie Konto, Netzwerk und Warnung vor dem Bestätigen. Diese Aktion entfernt die Guardian-Recovery on-chain; sie schaltet nicht nur E-Mails ab.</figcaption>
</figure>

### Überwachung der Hinweise prüfen

<figure>
  <a className="pali-media-link" href="/img/screens/sysnode-recovery-enrollment.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/sysnode-recovery-enrollment.png" alt="Mit Sysnode-Wiederherstellungshinweisen verknüpftes Konto wartet auf erste Blockchain-Prüfungen" />
  </a>
  <figcaption>Sysnode zeigt für jedes verknüpfte Konto den Wiederherstellungs- und Überwachungsstatus an. In diesem Beispiel wird der Blockchain-Verlauf noch geprüft.</figcaption>
</figure>
