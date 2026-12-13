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

Cette version refuse les demandes de signature, de transaction et de traitement par lot EVM des dapps. En cas d’erreur `4200`, évitez de réessayer ou de changer de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
