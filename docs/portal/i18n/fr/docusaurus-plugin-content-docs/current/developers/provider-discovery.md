---
title: Découverte du provider
---

Utilisez EIP-6963 pour la découverte de provider EVM et `window.pali` pour la découverte UTXO/Syscoin.

## Découverte EIP-6963

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Sélecteur de provider de dapp de test montrant Pali Wallet annoncé via EIP-6963" />
</a>
  <figcaption>Préférez le provider Pali EIP-6963 lorsque plusieurs portefeuilles sont installés.</figcaption>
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

Utilisez le fournisseur choisi `paliEvm` pour chaque requête et événement des exemples. Si Pali est absent ou si plusieurs fournisseurs annoncent le même identifiant, demandez à l’utilisateur de choisir. Canary doit être sélectionné explicitement. L’identifiant seul ne garantit pas l’identité du portefeuille.

## Découverte du provider UTXO

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Recommandation pratique

- EVM · `paliEvm` (EIP-6963)
- Dapp UTXO : exigez `window.pali`.
- Dapp bimode : conservez les deux providers et routez les méthodes selon le type de compte/réseau.
