---
title: Modèle de sécurité
---

Pali est un portefeuille non dépositaire. Il n'expose pas les clés privées aux dapps. Les dapps envoient des requêtes au provider injecté, Pali valide et route ces requêtes, et les utilisateurs approuvent les actions sensibles dans l'interface de l'extension.

## Principes fondamentaux

- **Connexions limitées par origine :** les connexions sont stockées par hôte de dapp.
- **Un compte actif par dapp :** un site connecté a un seul compte actif à la fois, même si de nombreux sites peuvent être connectés.
- **Validations sérialisées :** les requêtes bloquantes qui ouvrent des popups sont coordonnées afin que les utilisateurs ne soient pas submergés par des validations concurrentes.
- **Vérifications de famille de réseau :** les méthodes EVM et les méthodes UTXO sont séparées. Les appels vers la mauvaise famille doivent être traités comme des erreurs de dapp récupérables.
- **Isolation du provider :** Pali injecte les providers dans la page de premier niveau. Il ne les injecte pas dans les iframes.

## Ce que les dapps reçoivent

Les dapps reçoivent des identifiants de compte publics, l'état du provider, des signatures, des hachages de transaction et des résultats RPC explicites. Elles ne reçoivent jamais de phrases de récupération, de clés privées, de matériel privé passkey ni de secrets d'authenticator.

Sauvegardez les clés importées séparément. La phrase de récupération restaure les comptes qui en dérivent.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
