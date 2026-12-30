---
title: Fehler
---

```js
try {
  await paliEvm.request({
    method: 'eth_requestAccounts',
  });
} catch (error) {
  switch (error.code) {
    case 4001:
      console.log('User rejected the request.');
      break;
    case 4100:
      console.log('The dapp is not authorized.');
      break;
    case 4200:
      console.log('The method is unsupported.');
      break;
    default:
      console.error(error);
  }
}
```

## Häufige Kategorien

| Code | Bedeutung |
| --- | --- |
| `4001` | Der Nutzer hat die Anfrage abgelehnt. |
| `4100` | Nicht autorisiertes Konto oder nicht autorisierte Methode. |
| `4101` | Die Methode ist nur für eine andere Chain-Familie verfügbar. |
| `4200` | Nicht unterstützte Methode. |
| `4900` | Provider nicht verbunden. |
| `4901` | Provider nicht mit der angeforderten Chain verbunden. |
| `5710` | Für die Chain des EIP-5792-Bundles ist in der Wallet kein RPC konfiguriert (`wallet_getCallsStatus` / `wallet_showCallsStatus`). |
| `5720` | Stapel-ID bereits vergeben. Prüfe die vorherige Übermittlung. |
| `5730` | Unbekannte EIP-5792-Bundle-ID in `wallet_getCallsStatus` / `wallet_showCallsStatus`. |

Siehe [Fehlercodes](../reference/error-codes.md) für die ausführlichere Referenz.

## Unterbrochene Anfragen erneut versuchen

Eine Zeitüberschreitung, ein geschlossenes Freigabefenster oder eine unterbrochene Verbindung beweist nicht immer, dass eine Transaktion nie gesendet wurde. Prüfen Sie bekannte Transaktions-Hashes, den Transaktionsverlauf oder den Bundle-Status, bevor Sie eine weitere Signatur oder Übermittlung anfordern. Eine bestätigte Übermittlung bleibt erfolgreich, auch wenn die spätere Aktualisierung des lokalen Transaktionsverlaufs fehlschlägt.

Pali unterstützt weder `eth_sign` noch `eth_signTransaction`. Verwende [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) nur, wenn das verbundene Frame-Konto Unterstützung für atomare Ausführung meldet. Brich bei Fehler `4200` den Vorgang ab und zeige die Fehlermeldung an.
