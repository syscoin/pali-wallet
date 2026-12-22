---
title: Descubrimiento de proveedor
---

Usa EIP-6963 para el descubrimiento de proveedor EVM y `window.pali` para el descubrimiento UTXO/Syscoin.

## Descubrimiento EIP-6963

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Selector de proveedor de dapp de prueba que muestra Pali Wallet anunciada mediante EIP-6963" />
</a>
  <figcaption>Prefiere el proveedor Pali EIP-6963 cuando hay varias billeteras instaladas.</figcaption>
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

Usa el proveedor seleccionado `paliEvm` para todas las solicitudes y eventos de los ejemplos. Si falta Pali o varios proveedores anuncian el mismo identificador, pide al usuario que elija. Canary se elige por separado. El identificador por sí solo no autentica la cartera.

## Descubrimiento de proveedor UTXO

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Recomendación práctica

- EVM · `paliEvm` (EIP-6963)
- Dapp UTXO: requiere `window.pali`.
- Dapp de doble modo: conserva ambos proveedores y enruta métodos por tipo de cuenta/red.
