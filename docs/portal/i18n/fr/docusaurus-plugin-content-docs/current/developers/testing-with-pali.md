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

Utilisez Yarn 1.22.22 avec la version de Node.js indiquée dans le fichier `.nvmrc` de chaque dépôt. Ces exemples utilisent nvm. La dapp de test nécessite `yarn setup` pour exécuter les scripts d’installation requis.

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

Laissez le serveur tourner et ouvrez `http://localhost:9011`.

## Extension Pali locale

Exécutez les commandes suivantes dans un autre terminal.

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

Chargez ensuite `build/chrome` via la page développeur des extensions du navigateur.

## Requêtes EVM

Utilisez un compte ordinaire sur Ethereum (1) ou NEVM (57 ou 5700). Pour envoyer des fonds depuis Ethereum Sepolia (11155111), ajoutez d’abord ce réseau de test depuis la liste des réseaux.

Sur les deux réseaux zkSYS, les comptes ECDSA ordinaires ne peuvent pas envoyer de transactions via une dapp. La signature Frame pour les sites n’est pas encore ouverte au public. Sur 5757, les sites configurés peuvent demander des signatures et des transferts aux comptes Frame compatibles via les méthodes standard. Sur 57057, aucun signataire n’est disponible pour les sites.

Utilisez `eth_sendTransaction` pour une transaction, `personal_sign` pour un message et `eth_signTypedData_v4` pour des données structurées. L’autorisation du jeton et le transfert via le pont nécessitent deux confirmations distinctes.

Lors des tests sur mobile, l’autorisation de réception sur NEVM (5700) permet uniquement de vérifier et de confirmer l’adresse de réception. Elle ne permet ni de dépenser des fonds ni de changer la source sélectionnée. Sans cette autorisation, saisissez et vérifiez manuellement l’adresse de réception distincte.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
