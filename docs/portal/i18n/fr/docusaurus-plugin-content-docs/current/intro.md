---
title: Bienvenue dans Pali
slug: /
---

Pali est un portefeuille sous forme d'extension de navigateur pour les personnes et les applications qui ont besoin d'un accès blockchain à la fois basé sur des comptes et basé sur UTXO depuis une même couche de sécurité.

Connectez un site, changez de réseau et consultez vos soldes ou reçus avec `window.ethereum`.

## Choisissez votre parcours

- **Utilisateurs** : commencez par [Bien démarrer](./users/getting-started.md).
- **Développeurs EVM** : commencez par [Découverte du provider](./developers/provider-discovery.md) et [Vue d'ensemble de l'API EVM](./evm-api/overview.md).
- **Développeurs UTXO et Syscoin** : commencez par [Vue d'ensemble de l'API UTXO et Syscoin](./utxo-syscoin-api/overview.md).
- [Frames et alertes des gardiens](./users/frames-and-guardians.md)

## Surfaces de provider

| Provider | Famille de chaîne | Usage principal |
| --- | --- | --- |
| `window.ethereum` | EVM | Accès aux comptes, autorisations et choix du réseau |
| `window.pali` | UTXO / Syscoin | Comptes Syscoin UTXO, signature PSBT, flux xpub/adresse de rendu de monnaie et assistants d'actifs. |

## Modèle de sécurité important

Pali est volontairement conservateur. Les dapps se connectent par hôte, les validations bloquantes sont sérialisées, les incompatibilités de type de réseau sont traitées explicitement et les utilisateurs approuvent les actions sensibles dans l'interface de l'extension. De nombreux sites peuvent être connectés, mais chaque site n'a qu'un seul compte connecté actif à la fois.
