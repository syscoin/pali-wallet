---
title: Frames et alertes des gardiens
---

## Transactions Frame

Une Frame sépare l’autorisation du compte, le paiement des frais et l’exécution. Pali peut consulter les reçus sur les réseaux compatibles. Cette version ne propose pas de signer des Frames sur les réseaux publics via Envoyer, une dapp utilisant le fournisseur injecté ou WalletConnect.

Pour déplacer des fonds depuis un ancien compte ECDSA, utilisez Envoyer dans le portefeuille sur un réseau compatible. Vérifiez la destination par un autre moyen, puis contrôlez le réseau et les frais. L’ancien compte signe le transfert.

Le contrat facultatif de récupération des Frames zkSYS permet aux gardiens de voter depuis leur compte. Lorsque le seuil de votes pour le même engagement du nouveau propriétaire est atteint, le délai commence. La récupération doit être finalisée dans la fenêtre qui suit. Elle remplace l’engagement du propriétaire sans transférer de fonds.

## Alertes des gardiens

Si un compte existant utilise la récupération par gardiens, Pali peut suivre les changements de règles et les demandes de récupération sur les réseaux compatibles. Vérifiez le compte, le réseau, l’opération et le délai sur la chaîne. Les alertes peuvent arriver en retard.

Une demande peut être en attente, terminée, annulée ou expirée. Une alerte ne permet pas d’approuver ni d’annuler une demande. Gardez votre phrase de récupération secrète.
