---
title: Bien démarrer comme utilisateur
---

Pali pour EVM, Syscoin et Bitcoin

## Configuration de base

1. Installez l'extension Pali.
2. Créez un nouveau portefeuille ou importez une phrase de récupération existante.
3. Définissez un mot de passe fort.
4. Sauvegardez votre phrase de récupération hors ligne.
5. Choisissez le réseau que vous voulez utiliser.
6. Connectez-vous uniquement aux dapps auxquelles vous faites confiance.

## Configuration et chargement

Gardez la configuration inachevée ouverte et visible. La quitter, la masquer ou la recharger efface les données sensibles saisies et peut vous obliger à recommencer. Conservez la phrase de récupération que vous avez sauvegardée.

Si Pali ne peut pas confirmer que la création du portefeuille est terminée, laissez-le se recharger et vérifier le portefeuille. Si un écran de déverrouillage apparaît, utilisez le mot de passe que vous venez de définir. Ne supposez pas qu’une réponse interrompue signifie qu’aucun portefeuille n’a été créé et ne relancez pas immédiatement la création.

Pendant une opération lente, Pali peut afficher des options de récupération tout en laissant la navigation disponible. Les actions sensibles attendent toujours que le compte et le réseau se stabilisent. Recevoir masque temporairement l’adresse, le code QR et le bouton de copie ; les demandes au faucet attendent également. Vérifiez à nouveau le compte et le réseau avant de continuer.

## Connexion à une dapp

Lorsqu'un site demande l'accès, Pali ouvre une popup de connexion qui affiche le site et vous permet de choisir le compte. Une dapp ne reçoit que l'adresse du compte connecté et l'état du provider approuvé.

Pali stocke les connexions par site. Vous pouvez connecter différents sites à différents comptes, mais chaque site a un seul compte actif à la fois.

## Comptes EVM

Connectez un site, changez de réseau et consultez vos soldes ou reçus avec `window.ethereum`.

Les dapps EVM peuvent demander :

- accès au compte
- demandes de suivi de jeton
- demandes d'ajout/changement de chaîne

Pour rechercher ou ajouter des actifs, consultez [Détection de jetons et API d’explorateurs](./token-discovery-and-explorer-apis). Ce guide décrit les importations manuelles, les formats d’API pris en charge, les paramètres réseau et les limites d’accès des fournisseurs.

## Comptes UTXO

Utilisez les comptes UTXO pour Syscoin UTXO et les flux de transaction de style Bitcoin. Les dapps UTXO peuvent demander un état tenant compte du xpub, des adresses de rendu de monnaie, la signature PSBT et la diffusion de transactions.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
