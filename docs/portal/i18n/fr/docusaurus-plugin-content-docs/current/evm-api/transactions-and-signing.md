---
title: Requêtes EVM
---

Connectez un site, changez de réseau et consultez vos soldes ou reçus avec `window.ethereum`.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Une dapp connectée peut utiliser `eth_sendRawTransaction` pour diffuser une transaction déjà signée. Pali transmet les données signées au nœud EVM sélectionné sans les signer. Le nœud peut refuser la transaction.

Pali refuse les demandes des dapps visant à signer des messages ou des transactions EVM ou à envoyer des lots d’appels. En cas d’erreur `4200`, ne relancez pas la demande et ne changez pas de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
