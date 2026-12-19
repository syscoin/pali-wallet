---
title: Modes EVM et UTXO
---

Pali prend en charge les réseaux EVM basés sur des comptes et les réseaux basés sur UTXO. L'extension utilise des surfaces de provider séparées parce que les modèles de compte sont fondamentalement différents.

## Mode EVM

Connectez un site, changez de réseau et consultez vos soldes ou reçus avec `window.ethereum`.

Exemples :

- dapps sur le réseau principal d’Ethereum et sur Syscoin NEVM
- interactions ERC-20, ERC-721 et ERC-1155

Vous pouvez consulter vos soldes et vos reçus sur zkSYS et sur son réseau de test (zkTanenbaum). Sur ces deux réseaux, Pali bloque actuellement les demandes des sites web pour signer des messages ou envoyer des transactions, y compris celles d’Earn.

## Mode UTXO

Le mode UTXO est destiné aux dapps qui utilisent `window.pali`. Il prend en charge l'état de compte Syscoin UTXO, les intégrations tenant compte du xpub, la signature PSBT, la diffusion de transactions et les flux d'actifs SPT.

Exemples :

- applications d'actifs Syscoin UTXO
- flux PSBT de type Bitcoin
- dapps qui ont besoin d'une adresse de rendu de monnaie
- dapps qui lisent l'historique des transactions UTXO

## Changer de mode

Si une dapp demande une méthode pour la mauvaise famille de chaînes, Pali peut exiger un changement de réseau. Les dapps doivent gérer ces erreurs proprement et guider les utilisateurs vers le bon réseau.

```js
await window.ethereum.request({
  method: 'eth_changeUTXOEVM',
  params: [{ chainId: 57 }],
});

await window.pali.request({
  method: 'sys_changeUTXOEVM',
  params: [{ chainId: 57 }],
});
```

Passer d'un contexte UTXO à un contexte EVM peut exiger de reconnecter la dapp, car la famille de compte active change.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
