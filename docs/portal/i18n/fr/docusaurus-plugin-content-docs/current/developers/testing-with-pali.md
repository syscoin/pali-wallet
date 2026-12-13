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

Pali refuse les demandes des dapps visant à signer des messages ou des transactions EVM ou à envoyer des lots d’appels. En cas d’erreur `4200`, ne relancez pas la demande et ne changez pas de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
