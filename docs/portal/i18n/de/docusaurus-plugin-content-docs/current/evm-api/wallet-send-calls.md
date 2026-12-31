---
title: EIP-5792
---

Auf NEVM (57), Tanenbaum (5700) und zkSYS (5757) kannst du mit einem verbundenen Frame-Konto mehrere Aufrufe in ihrer Ausführungsreihenfolge als eine Transaktion prüfen. Dafür muss das Netzwerkprofil aktiviert sein. Prüfe jedes Mal die Funktionen des ausgewählten Kontos. Mit einem gewöhnlichen Konto oder ohne Frame-Profil kannst du keinen Stapel senden.

```js
async function sendBatch(account, calls, id) {
  const rpc = (method, params) => window.ethereum.request({ method, params });
  const chainId = await rpc('eth_chainId', []);
  const caps = await rpc('wallet_getCapabilities', [account, [chainId]]);
  if (caps[chainId]?.atomic?.status !== 'supported') {
    throw new Error('Atomic calls unavailable');
  }
  return rpc('wallet_sendCalls', [{
    version: '2.0.0', from: account, chainId, id, atomicRequired: true, calls,
  }]);
}
```

Gib ein bis acht Aufrufe mit expliziten Zieladressen und insgesamt höchstens 24 KiB Aufrufdaten an. Je nach Gaslimit können weniger Aufrufe möglich sein. Jeder Aufruf akzeptiert `to`, `data` und `value`. Pali kümmert sich um Gebühren, Bereitstellung und Schlüsselrotation. Nutze für registrierte NEVM-Bridge-Vorgänge den eigenen Bridge-Ablauf.

## Rückgabewerte

Senden Sie die ursprünglichen Token-Aufrufe an Pali. Für die folgenden Aufrufe mit einem nativen `value` von null verwendet Pali intern die Funktion `executeChecked` des Frame-Kontos. Das Konto selbst ruft weiterhin den Token-Vertrag auf.

- `transfer(address,uint256)` und `approve` am Token-Vertrag, um Permit2 eine Freigabe zu erteilen oder sie zu widerrufen.
- Beide Freigabeaufrufe für denselben Token in der direkten Folge `approve(spender, n)` → Aufruf von `spender` → `approve(spender, 0)` mit `n > 0`.

Andere einzelne Freigaben und `transferFrom` haben dieselben Selektoren wie ERC-721 und werden nicht automatisch geprüft. Geprüfte Aufrufe müssen genau 32 Byte mit dem ABI-Wert `true` zurückgeben. Ein Revert oder eine geprüfte Rückgabe von `false`, leeren oder fehlerhaften Daten macht alle Anwendungsaufrufe rückgängig und stellt frühere Freigaben wieder her. Gebühren und Schlüsselrotation können bestehen bleiben.

## Permit2 und Universal Router

Gib für einen Swap mit neuen Freigaben fünf unmittelbar aufeinanderfolgende Aufrufe an.

Permit2 am Token-Vertrag freigeben → Router in Permit2 freigeben → Swap → Router-Freigabe in Permit2 widerrufen → Token-Freigabe auf null setzen.

Beide Freigaben müssen dem exakten Eingabebetrag entsprechen. Eine Permit-Signatur ist nicht nötig. Pali akzeptiert genau einen obligatorischen V2- oder V3-Swap mit festem Eingabebetrag und positiver Mindestausgabe an das aufrufende Konto. Prüfe die Swap-Frist und den Ablauf der Permit2-Freigabe. Beide müssen innerhalb von 30 Minuten ab dem aktuellen Block liegen. Die Freigabe muss mindestens bis zur Frist gelten oder mit `0` den Zeitstempel des Ausführungsblocks verwenden. Prüfe Vertragsadressen und verbleibende Freigaben. Ein Router kann interne Fehler abfangen.

## Status

Gib eine neue hexadezimale ID an und speichere sie vor dem Senden. Version 2 gibt `{ id }` zurück. Frage `wallet_getCallsStatus` mit `params: [id]` vom selben Ursprung, Konto und Netzwerk ab. Status `100` bedeutet ausstehend, `200` erfolgreich in einen Block aufgenommen und `500`, dass die Anwendungsaufrufe rückgängig gemacht wurden. Bis zur Finalität kann sich die Aufnahme noch ändern. Geht die Antwort verloren oder meldet Fehler `5720` eine doppelte ID, prüfe den Status, bevor du eine weitere Signatur anforderst. Eine Statusabfrage sendet die Transaktion nie erneut.

Nach dem Entfernen eines Status bleibt die ID für dieselbe Website und denselben Absender auf dieser Installation gesperrt. Bei `400` hat eine andere lokal signierte Frame-Transaktion dieselbe Nonce verbraucht. Pali prüft über den RPC-Anbieter bis zu acht Alternativen und die Finalität. Bei unklaren Daten oder einer Ersetzung auf einem anderen Gerät kann der Status bei `100` bleiben. Prüfe vor einer erneuten Signatur den Kontoverlauf.

Fehlt später der Beleg der Ersatztransaktion, bleibt der Status bei `400`, solange der kanonische Block die Aufnahme bestätigt. Fehlt dieser Block oder widerspricht er dem gespeicherten Nachweis, schlägt die Statusprüfung fehl.

Frame meldet `500`, wenn alle angeforderten Aufrufe rückgängig gemacht wurden. [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) nennt nur Gasgebühren als Ausnahme. In diesen Netzwerken wird vor den Aufrufen die Nonce erhöht und der Inhaberschlüssel gewechselt. Auch eine erstmalige Kontobereitstellung bleibt bestehen. Der Schlüsselwechsel macht ausstehende ERC-1271-Signaturen ungültig. Prüfen Sie bestehende Freigaben separat.

[Frames und Warnungen zur Wiederherstellung](../users/frames-and-guardians.md)
