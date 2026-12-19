---
title: Glossaire
---

## Famille de compte

Le modèle de compte de portefeuille utilisé par un réseau. Les comptes EVM sont basés sur des comptes. Les comptes Syscoin UTXO et de style Bitcoin sont basés sur UTXO.

## EIP-1193

L'interface standard de provider JavaScript utilisée par les portefeuilles Ethereum via `provider.request()`.

## EIP-6963

Un standard de découverte multi-portefeuille qui permet aux dapps de découvrir des providers sans dépendre uniquement de `window.ethereum`.

## PSBT

Partially Signed Bitcoin Transaction. Un format courant pour coordonner la signature de transactions UTXO.

## SPT

Syscoin Platform Token, un actif du côté Syscoin UTXO.

## UTXO

Unspent Transaction Output. Le modèle de compte utilisé par les chaînes de type Bitcoin et Syscoin UTXO.

## WebAuthn

Le standard de navigateur derrière les passkeys. Il permet aux utilisateurs d'approuver des actions cryptographiques via des authenticators de plateforme, des clés matérielles ou des fournisseurs de passkey synchronisées.

## Transactions Frame

Une Frame sépare l’autorisation du compte, le paiement des frais et l’exécution. Pali peut consulter les reçus sur les réseaux compatibles. Cette version ne propose pas de signer des Frames sur les réseaux publics via Envoyer, une dapp utilisant le fournisseur injecté ou WalletConnect.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
