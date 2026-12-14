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

Sur Ethereum (1) et NEVM (57 ou 5700), un site connecté peut demander à un compte ordinaire d’envoyer une transaction ou de signer un message. Vérifiez chaque demande séparément. Cette procédure de signature ECDSA est indisponible sur zkSYS.

Utilisez `eth_sendTransaction` pour une transaction, `personal_sign` pour un message et `eth_signTypedData_v4` pour des données structurées. L’autorisation du jeton et le transfert via le pont nécessitent deux confirmations distinctes.

Une dapp connectée peut utiliser `eth_sendRawTransaction` pour diffuser une transaction déjà signée. Pali transmet les données signées au nœud EVM sélectionné sans les signer. Le nœud peut refuser la transaction.

Pali ne prend pas en charge `eth_sign`, `eth_signTransaction` ni les nouveaux lots `wallet_sendCalls`. En cas d’erreur `4200`, arrêtez le processus et affichez l’erreur à l’utilisateur.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
