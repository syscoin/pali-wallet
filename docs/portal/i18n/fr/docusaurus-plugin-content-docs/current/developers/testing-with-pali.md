---
title: Tester avec Pali
---

Utilisez la dapp de test Syscoin pour les tests d'intégration manuels et vos propres tests automatisés pour la logique applicative.

## Dapp de test hébergée

La dapp de test Syscoin est hébergée à l'adresse :

```text
https://syscoin-test-dapp.vercel.app/
```

## Dapp de test locale

Si vous devez tester des changements non publiés :

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Extension Pali locale

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Chargez ensuite `build/chrome` via la page développeur des extensions du navigateur.

## Requêtes EVM

Sur Ethereum (1) et NEVM (57 ou 5700), un site connecté peut demander à un compte ordinaire d’envoyer une transaction ou de signer un message. Vérifiez chaque demande séparément. Sur zkSYS (5757 et 57057), Pali refuse les demandes des dapps visant à signer des messages ou des transactions, ou à relayer des transactions déjà signées.

Utilisez `eth_sendTransaction` pour une transaction, `personal_sign` pour un message et `eth_signTypedData_v4` pour des données structurées. L’autorisation du jeton et le transfert via le pont nécessitent deux confirmations distinctes.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
