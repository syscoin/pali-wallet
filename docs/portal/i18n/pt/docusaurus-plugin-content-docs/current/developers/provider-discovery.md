---
title: Descoberta de provider
---

Use EIP-6963 para descoberta de provider EVM e `window.pali` para descoberta UTXO/Syscoin.

## Descoberta EIP-6963

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Seletor de provider da dapp de teste mostrando a Pali Wallet anunciada por EIP-6963" />
</a>
  <figcaption>Prefira o provider Pali EIP-6963 quando várias carteiras estiverem instaladas.</figcaption>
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

Use o provedor escolhido `paliEvm` em todas as solicitações e eventos dos exemplos. Se o Pali estiver ausente ou vários provedores anunciarem o mesmo identificador, peça ao usuário que escolha. O Canary deve ser selecionado explicitamente. O identificador sozinho não autentica a carteira.

## Descoberta de provider UTXO

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Recomendação prática

- EVM · `paliEvm` (EIP-6963)
- Dapp UTXO: exija `window.pali`.
- Dapp de modo duplo: mantenha ambos os providers e roteie métodos por tipo de conta/rede.
