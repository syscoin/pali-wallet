---
title: Tester avec Pali
---

Utilisez la dapp de test Syscoin pour les tests d'intégration manuels et vos propres tests automatisés pour la logique applicative.

## Dapp de test hébergée

La dapp de test Syscoin est hébergée à l'adresse :

```text
https://syscoin-test-dapp.vercel.app/
```

Elle inclut `wallet_prepareSmartAccount`, `wallet_sendCalls`, la génération de lots d'allowance ERC-20 et les requêtes de portefeuille courantes.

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

## Tests des comptes intelligents

1. Connectez Pali via le sélecteur de provider par défaut.
2. Créez un compte intelligent ou restaurez-en un.
3. Déployez le compte et approvisionnez-le si le test le nécessite.
4. Construisez un lot ERC-20 approve plus `transferFrom`.
5. Envoyez le lot avec `wallet_sendCalls`.
6. Vérifiez les appels décodés et confirmez le lot entier une seule fois dans Pali.
