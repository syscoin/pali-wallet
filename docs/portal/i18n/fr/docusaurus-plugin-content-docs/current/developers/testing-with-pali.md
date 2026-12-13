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

Cette version refuse les demandes de signature, de transaction et de traitement par lot EVM des dapps. En cas d’erreur `4200`, évitez de réessayer ou de changer de méthode de signature.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
