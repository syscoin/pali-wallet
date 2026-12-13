---
title: Confidentialité et sécurité
---

Pali est conçu pour minimiser ce que les dapps peuvent apprendre sans action explicite de l'utilisateur.

## Ce que Pali n'expose pas

Pali n'expose pas aux pages web les phrases de récupération, les clés privées, le matériel privé passkey, les mots de passe du portefeuille ni les listes de comptes sans restriction.

## Sécurité des connexions

Connectez-vous uniquement aux dapps auxquelles vous faites confiance. Une dapp connectée peut voir le compte que vous avez approuvé pour cette origine et peut demander de futures actions. Vous pouvez révoquer l'accès d'un site depuis le portefeuille.

## Fournisseurs de services réseau

Les fournisseurs RPC et Blockbook sélectionnés reçoivent les adresses de compte et les requêtes ou diffusions de transactions nécessaires à vos actions. Les requêtes de compte UTXO peuvent inclure une clé publique étendue (xpub). Les services de découverte de jetons, explorateurs, prix, découverte de réseaux et assistance matérielle reçoivent des requêtes selon l’opération. Ces services peuvent aussi voir votre adresse IP et les horaires des requêtes. Les dapps connectées reçoivent les comptes publics que vous approuvez et les signatures que vous autorisez.

Une demande peut être en attente, terminée, annulée ou expirée. Une alerte ne permet pas d’approuver ni d’annuler une demande. Gardez votre phrase de récupération secrète.
