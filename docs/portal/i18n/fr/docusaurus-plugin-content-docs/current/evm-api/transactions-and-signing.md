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

Sur Ethereum (1) et NEVM (57 ou 5700), un site connecté peut demander à un compte ordinaire d’envoyer une transaction ou de signer un message. Vérifiez chaque demande séparément. Sur zkSYS (5757 et 57057), les comptes ordinaires ne peuvent ni signer ni relayer des transactions via des dapps. Sur les réseaux 57, 5700 et 5757, les profils Frame activés prennent en charge les appels soumis à votre vérification, SIWE et certains messages typés. Avant le déploiement du compte, le vérificateur doit prendre en charge ERC-6492. Après le déploiement, utilisez ERC-1271. La rotation des clés invalide les signatures encore en circulation.

Utilisez `eth_sendTransaction` pour une transaction, `personal_sign` pour un message et `eth_signTypedData_v4` pour des données structurées. L’autorisation du jeton et le transfert via le pont nécessitent deux confirmations distinctes.

Sur Ethereum et NEVM, une dapp connectée peut utiliser `eth_sendRawTransaction` dans l’extension Pali pour relayer une transaction déjà signée. Pali n’ajoute aucune signature. Le nœud peut refuser la transaction.

Pali ne prend en charge ni `eth_sign` ni `eth_signTransaction`. N’utilisez [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) que si le compte Frame connecté indique qu’il prend en charge l’exécution atomique. En cas d’erreur `4200`, arrêtez le processus et affichez l’erreur à l’utilisateur.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
