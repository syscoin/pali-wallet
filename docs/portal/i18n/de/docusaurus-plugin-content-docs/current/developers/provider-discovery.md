---
title: Provider-Discovery
---

Verwenden Sie EIP-6963 für EVM-Provider-Discovery und `window.pali` für UTXO/Syscoin-Discovery.

## EIP-6963-Discovery

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Provider-Auswahl der Test-dapp, die Pali Wallet über EIP-6963 angekündigt zeigt" />
</a>
  <figcaption>Bevorzugen Sie den EIP-6963-Pali-Provider, wenn mehrere Wallets installiert sind.</figcaption>
</figure>

```js
export async function getPaliEthereumProvider(timeoutMs = 300, channel = 'stable') {
  if (channel !== 'stable' && channel !== 'canary') return null;
  const rdns = channel === 'canary' ? 'com.paliwallet.canary' : 'com.paliwallet';
  const matches = new Set();

  function onProvider(event) {
    const { info, provider } = event.detail ?? {};
    if (info?.rdns === rdns && typeof provider?.request === 'function') {
      matches.add(provider);
    }
  }

  window.addEventListener('eip6963:announceProvider', onProvider);
  try {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return matches.size === 1 ? matches.values().next().value : null;
  } finally {
    window.removeEventListener('eip6963:announceProvider', onProvider);
  }
}
```

Verwende in den Beispielen für alle Anfragen und Ereignisse den ausgewählten Provider `paliEvm`. Wenn Pali fehlt oder mehrere Provider dieselbe Kennung melden, lass den Nutzer wählen. Canary erfordert eine eigene Auswahl. Die Kennung allein bestätigt die Identität der Wallet nicht.

## UTXO-Provider-Discovery

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Praktische Empfehlung

- EVM · `paliEvm` (EIP-6963)
- UTXO-dapp: `window.pali` verlangen.
- Dual-Mode-dapp: Beide Provider behalten und Methoden nach Account-/Netzwerktyp routen.
