---
title: EIP-5792
---

Si vous avez l’identifiant d’un lot, consultez `wallet_getCallsStatus` ou ouvrez `wallet_showCallsStatus`. Le portefeuille indique qu’il ne prend en charge ni les nouveaux lots ni l’exécution atomique.

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

Cette version refuse les demandes de signature, de transaction et de traitement par lot EVM des dapps. En cas d’erreur `4200`, évitez de réessayer ou de changer de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
