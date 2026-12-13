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

Pali refuse les demandes des dapps visant à signer des messages ou des transactions EVM ou à envoyer des lots d’appels. En cas d’erreur `4200`, ne relancez pas la demande et ne changez pas de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
