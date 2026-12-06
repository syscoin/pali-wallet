---
title: Comptes intelligents Pali
---

Les comptes intelligents Pali sont des comptes de contrat que Pali peut créer, connecter et utiliser pour l’utilisateur. En dessous, le compte est modulaire : les validateurs autorisent les actions et les exécuteurs ajoutent des fonctions comme la récupération.

## Idée simple

- Une seule adresse conserve les fonds et reste celle que voient les dapps.
- Les comptes intelligents utilisent ECDSA, SLH-DSA ou une combinaison de validateurs installés avec un seuil d’approbation.
- Le parcours de récupération par gardiens peut remplacer le validateur actif après un délai.
- `wallet_sendCalls` peut exécuter plusieurs appels dans une seule opération atomique.

## Modèle technique

`PaliSmartAccount` exécute les appels et vérifie les signatures via des modules de type ERC-7579. `PaliSmartAccountFactory` calcule des adresses déterministes et déploie les comptes. Pali prépare les exécutions au format ERC-4337 et utilise ERC-1271 pour les signatures des comptes de contrat.

La factory accepte ECDSA et SLH-DSA comme validateurs initiaux. Le dernier installé devient actif. Pali déploie le compte avec une clé ECDSA du portefeuille, puis passe au validateur choisi si nécessaire.

## Deux rôles : les validateurs signent, les gardiens récupèrent

ERC-7579 sépare les rôles des modules, et Pali s'appuie délibérément sur cette séparation :

- **Les validateurs** vérifient les signatures des approbations normales du compte, notamment ECDSA et les politiques composites.
- **Les exécuteurs** peuvent exécuter des actions via un module installé. Le module de gardiens de Pali exige le seuil configuré et un délai. Le parcours guidé remplace le validateur actif ; le module on-chain n’est pas limité à cette action de l’interface.

Les gardiens disposent donc d’une autorité différée sur le compte. Un seuil compromis menace son contrôle et ses fonds. Le propriétaire actuel peut agir pendant le délai, mais doit faire confirmer sa protection avant une exécution malveillante. Voir [Récupération par gardiens](../users/smart-account-validators).

## Politiques de signature composites

Le validateur composite combine des validateurs enfants sous un seuil, ce qui transforme un compte en moteur de politiques :

- **1-of-N** — L’approbation d’un seul des validateurs configurés suffit.
- **t-of-N** — un quorum doit approuver. La forme naturelle pour les trésoreries partagées, les desks et les comptes contrôlés par une équipe.
- **N-of-N** — chaque validateur configuré doit approuver. Pour les comptes à assurance maximale.

Pali collecte actuellement les approbations des validateurs enfants intégrés disponibles localement jusqu’au seuil. Cette version ne prend pas en charge les composites imbriqués ni la collecte d’approbations externes ou entre appareils. La récupération par gardiens reste indépendante de la politique du validateur actif.

## Agilité des validateurs et préparation post-quantique

Les comptes intelligents utilisent ECDSA, SLH-DSA ou une combinaison de validateurs installés avec un seuil d’approbation. Les modules on-chain correspondants doivent être déployés et les clés ou identifiants locaux nécessaires disponibles. Les modules remplaçables permettent aussi d’adopter plus tard d’autres schémas de signature sur la même adresse. Un changement de validateur ne déplace ni fonds, ni historique, ni intégrations.

Le module de gardiens vérifie les approbations ECDSA des adresses normales et ERC-1271 des comptes de contrat. Pali peut utiliser les gardiens locaux à clés et les comptes intelligents locaux déjà déployés pour lesquels il peut signer, y compris SLH-DSA. Un gardien externe indisponible comme signataire local nécessite un parcours d’approbation externe.

## Pour les institutions et les équipes

Utilisez ECDSA ou une politique composite pour les approbations de l’équipe, des gardiens pour la récupération après délai et un compte approvisionné pour régler les frais de déploiement et d’exécution. Documentez qui contrôle chaque validateur, qui sont les gardiens et ce que signifie le délai de récupération.

Pali affiche un avertissement particulier si une dapp demande des propriétaires ECDSA externes, car ces adresses pourront approuver des actions futures du compte.

## Méthode dapp

```js
const account = await window.ethereum.request({
  method: 'wallet_prepareSmartAccount',
  params: [{ label: 'Trading account' }],
});
```

Si `authenticator` est omis, Pali utilise une clé ECDSA du portefeuille.

## Réseaux pris en charge

Les comptes intelligents Pali fonctionnent sur les chaînes EVM compatibles où la factory et les modules Pali existent aux adresses attendues par Pali. Ce n'est pas limité aux chaînes opérées par Pali : si la chaîne active expose le déployeur CREATE2 canonique, Pali peut déployer la configuration de compte intelligent manquante directement depuis le portefeuille. Ouvrez Pali Settings, allez dans Advanced, puis utilisez le bouton Deploy dans **Smart account setup**.

## Contrôle utilisateur

L'utilisateur voit le site demandeur, le label du compte, l'authenticator demandé et les éventuelles adresses d'owners ECDSA externes avant d'approuver. Pali affiche la progression du déploiement, de l'installation des modules et de la confirmation avant de connecter le compte intelligent à la dapp.

## Références de standards

- [ERC-4337 account abstraction](https://eips.ethereum.org/EIPS/eip-4337)
- [ERC-7579 modular smart accounts](https://eips.ethereum.org/EIPS/eip-7579)
- [ERC-1271 contract signature validation](https://eips.ethereum.org/EIPS/eip-1271)
