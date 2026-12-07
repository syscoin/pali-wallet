---
title: Pali Smart Accounts
---

Pali Smart Accounts sind Contract-Konten, die Pali für Nutzer erstellen, verbinden und bedienen kann. Technisch ist das Konto modular: Validatoren autorisieren Aktionen, Executor-Module fügen Funktionen wie Recovery hinzu.

## Einfach erklärt

- Eine Konto-Adresse hält die Assets und ist die Adresse, die Dapps sehen.
- Smart Accounts verwenden ECDSA, SLH-DSA oder eine Kombination installierter Validatoren mit einer festgelegten Freigabeschwelle.
- Guardian-Recovery kann den aktiven Validator nach einer Wartezeit ersetzen.
- `wallet_sendCalls` kann mehrere Calls als eine atomare Aktion ausführen.

## Technisches Modell

`PaliSmartAccount` führt Calls aus und validiert Signaturen über ERC-7579-style Module. `PaliSmartAccountFactory` leitet deterministische Adressen ab und deployed Konten. Pali nutzt ERC-4337-style Encoding und EIP-1271 für Contract-Signaturen. Die Factory akzeptiert ECDSA und SLH-DSA als initiale Validatoren. Der zuletzt installierte Validator wird aktiv. Pali stellt das Konto zunächst mit einem ECDSA-Schlüssel der Wallet bereit. Bei Bedarf wechselt es anschließend zum gewählten Validator.

## Zwei Rollen: Validatoren signieren, Guardians stellen wieder her

ERC-7579 trennt Modulrollen, und Pali setzt bewusst auf diese Trennung:

- **Validatoren** prüfen Signaturen für normale Kontofreigaben, etwa ECDSA und Composite-Policies.
- **Executors** können Kontoaktionen über ein installiertes Modul ausführen. Palis Guardian-Modul verlangt den konfigurierten Threshold und eine Wartezeit. Der geführte Wallet-Ablauf ersetzt den aktiven Validator; das On-Chain-Modul ist nicht auf diese UI-Aktion beschränkt.

Guardians besitzen somit verzögerte Kontoberechtigungen. Ein kompromittierter Threshold gefährdet Kontrolle und Guthaben. Der aktuelle Eigentümer kann während der Wartezeit reagieren, muss seine Schutzmaßnahme aber vor einer bösartigen Ausführung bestätigen lassen. Siehe [Guardian-Recovery](../users/smart-account-validators).

## Composite-Signatur-Policies

Der Composite-Validator kombiniert Kind-Validatoren unter einem Threshold und macht ein Konto damit zu einer Policy-Engine:

- **1-of-N** — Ein konfigurierter Validator muss zustimmen.
- **t-of-N** — ein Quorum muss freigeben. Die natürliche Form für gemeinsame Treasuries, Trading-Desks und teamkontrollierte Konten.
- **N-of-N** — jeder konfigurierte Validator muss freigeben. Konten mit maximaler Absicherung.

Pali sammelt derzeit lokal verfügbare Freigaben eingebauter Kind-Validatoren bis zum Threshold. Verschachtelte Composites und das Sammeln externer oder geräteübergreifender Freigaben werden von dieser Wallet-Version nicht unterstützt. Guardian-Recovery bleibt von der aktiven Validator-Policy unabhängig.

## Validator-Agilität und Post-Quanten-Bereitschaft

Smart Accounts verwenden ECDSA, SLH-DSA oder eine Kombination installierter Validatoren mit einer festgelegten Freigabeschwelle. Die jeweiligen On-Chain-Module müssen bereitgestellt und die benötigten lokalen Schlüssel oder Zugangsdaten verfügbar sein. Austauschbare Module ermöglichen auch spätere Signaturverfahren auf derselben Konto-Adresse. Ein Validatorwechsel verschiebt weder Gelder noch Verlauf oder Integrationen.

Das Guardian-Modul prüft ECDSA-Freigaben normaler Adressen und ERC-1271-Freigaben von Vertragskonten. Pali kann lokale schlüsselbasierte Guardians sowie bereits bereitgestellte lokale Smart-Account-Guardians verwenden, für die es signieren kann, einschließlich SLH-DSA. Ein externer, lokal nicht signierbarer Guardian benötigt einen externen Freigabeablauf.

## Für Institutionen und Teams

Verwenden Sie ECDSA oder eine kombinierte Richtlinie für gemeinsame Freigaben, Guardians für die Wiederherstellung mit Wartefrist und ein finanziertes Gebührenkonto für Bereitstellung und Ausführung. Dokumentieren Sie die Validatoren, die Guardians und die Wartefrist für die Wiederherstellung.

Pali warnt ausdrücklich, wenn eine Dapp externe ECDSA-Owner anfordert, weil diese Adressen zukünftige Kontoaktionen autorisieren können.

## Dapp-Methode

```js
const account = await window.ethereum.request({
  method: 'wallet_prepareSmartAccount',
  params: [{ label: 'Trading account' }],
});
```

Ohne Angabe von `authenticator` verwendet Pali einen ECDSA-Schlüssel der Wallet.

## Unterstützte Netzwerke

Pali Smart Accounts funktionieren auf kompatiblen EVM-Chains, auf denen die Pali Factory und Module an den von Pali erwarteten Adressen existieren. Das ist nicht auf von Pali betriebene Chains beschränkt: Wenn die aktive Chain den kanonischen CREATE2-Deployer bereitstellt, kann Pali die fehlende Smart-Account-Einrichtung direkt in der Wallet deployen. Öffnen Sie Pali Settings, gehen Sie zu Advanced und nutzen Sie bei **Smart account setup** den Deploy-Button.

## Benutzerkontrolle

Der Nutzer sieht vor der Freigabe die anfragende Website, das Konto-Label, den angeforderten Authenticator und etwaige externe ECDSA-Owner-Adressen. Pali zeigt Deployment, Modulinstallation und Bestätigungsfortschritt an, bevor der Smart Account mit der Dapp verbunden wird.

## Standard-Referenzen

- [ERC-4337 account abstraction](https://eips.ethereum.org/EIPS/eip-4337)
- [ERC-7579 modular smart accounts](https://eips.ethereum.org/EIPS/eip-7579)
- [ERC-1271 contract signature validation](https://eips.ethereum.org/EIPS/eip-1271)
