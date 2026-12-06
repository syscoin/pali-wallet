---
title: Confidentialité et sécurité
---

Pali est conçu pour minimiser ce que les dapps peuvent apprendre sans action explicite de l'utilisateur.

## Ce que Pali n'expose pas

Pali n'expose pas aux pages web les phrases de récupération, les clés privées, le matériel privé passkey, les mots de passe du portefeuille ni les listes de comptes sans restriction.

## Ce que les dapps peuvent demander

Les dapps peuvent demander des adresses de compte publiques, l'état du provider, l'état du réseau, des signatures, des approbations de transaction, la signature PSBT, des approbations de suivi d'actifs, le changement de chaîne, la création de compte intelligent et l'exécution groupée.

## Sécurité des connexions

Connectez-vous uniquement aux dapps auxquelles vous faites confiance. Une dapp connectée peut voir le compte que vous avez approuvé pour cette origine et peut demander de futures actions. Vous pouvez révoquer l'accès d'un site depuis le portefeuille.

## Données blockchain publiques

L'activité blockchain est publique. Votre adresse, votre historique de transactions, vos approbations de jetons, votre activité UTXO, le déploiement de compte intelligent et l'activité de compte intelligent peuvent être visibles sur des explorers et des indexeurs.

## Fournisseurs de services réseau

Les fournisseurs RPC et Blockbook sélectionnés reçoivent les adresses de compte et les requêtes ou diffusions de transactions nécessaires à vos actions. Les requêtes de compte UTXO peuvent inclure une clé publique étendue (xpub). Les services de découverte de jetons, explorateurs, prix, découverte de réseaux et assistance matérielle reçoivent des requêtes selon l’opération. Ces services peuvent aussi voir votre adresse IP et les horaires des requêtes. Les dapps connectées reçoivent les comptes publics que vous approuvez et les signatures que vous autorisez.

## Confidentialité des comptes intelligents

Les modules et les exécutions des comptes intelligents sont publics sur la blockchain. Si une dapp demande d’installer un propriétaire ECDSA ou un module de récupération, vérifiez les adresses des propriétaires et les paramètres de récupération avant d’approuver.
