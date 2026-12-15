---
title: Frames et alertes des gardiens
---

## Transactions Frame

Une Frame sépare l’autorisation, le paiement des frais et l’exécution. Pali peut consulter les reçus sur les réseaux compatibles. La signature de Frames zkSYS et la configuration de Guardian ne sont pas encore disponibles sur les réseaux publics. Seule l’interface de Pali permet de gérer Guardian et les clés de paiement. Les dapps ne peuvent pas demander de modification.

Pour déplacer des fonds depuis un ancien compte ECDSA, utilisez Envoyer dans le portefeuille sur un réseau compatible. Vérifiez la destination par un autre moyen, puis contrôlez le réseau et les frais. L’ancien compte signe le transfert.

## Protection des paiements

Vous conservez votre adresse zkSYS et votre solde. Vous pouvez configurer séparément la protection des paiements et la récupération.

En mode **Standard**, la clé du titulaire suffit pour payer. En mode **Protégé**, il faut toujours les deux clés de paiement, même sans délai. Si vous fixez un délai, mettez d’abord le paiement en attente. Une fois le délai écoulé, vous avez 7 jours pour le valider avec les deux clés.

- **Dans ce portefeuille** — Choisissez une clé distincte du même compte ou un autre compte Pali local. Ils partagent votre phrase de récupération.
- **Avec une autre personne** — Montrez votre QR code d’association. Dans son portefeuille Pali, cette personne choisit **Approuver pour un autre compte** et scanne le code. Scannez en retour sa carte d’approbation. Comparez l’adresse et la clé sur les deux écrans. Montrez ensuite le QR code de configuration et scannez la confirmation de cette personne. Chaque paiement protégé nécessitera son accord.

Dans les deux cas, Pali exige une nouvelle signature SHRINCS sans état avec la clé d’approbation pour confirmer les réglages. Cette vérification gratuite n’autorise aucun paiement, n’exporte aucune clé privée et n’ajoute aucune preuve supplémentaire sur la blockchain. L’activation fait l’objet d’une transaction distincte avec des frais de réseau.

## Options de récupération

Choisissez un autre compte Pali de confiance ou scannez le QR code du gardien. Le gardien lance la récupération en proposant de nouvelles clés.

| Mode | Qui peut terminer dans Pali après le délai | Qui peut refuser immédiatement |
| --- | --- | --- |
| Standard · Clé requise | Titulaire | Titulaire |
| Standard · Gardien seul | Gardien | Titulaire |
| Protégé · Clé requise | L’une des deux clés de paiement | Les deux clés |
| Protégé · Gardien seul | Gardien | Les deux clés |

En mode **Clé requise**, perdre toutes vos clés de paiement rend la récupération impossible. En mode **Gardien seul**, le gardien peut prendre le contrôle du compte sans votre accord. Une fois le délai écoulé, toute personne peut soumettre cette même demande sans la modifier, avant son expiration.

## Délais et gel d’urgence

La demande laisse les paiements actifs et conserve ceux en attente. Un compte standard ne permet pas de geler les paiements. Une personne qui vole la clé du titulaire peut donc encore dépenser les fonds.

Le délai de paiement éventuel précède le délai de récupération. Deux délais de 48 heures donnent 4 jours d’attente. Comparez les clés proposées à celles du portefeuille de destination. Terminez la récupération pendant la période qui suit. Elle installe les nouvelles clés et vide la file d’attente. Si une clé est requise, l’action **Approuver et récupérer** effectue ces deux opérations en une seule transaction. Après la récupération, un compte protégé conserve son gardien. Pour un compte standard, configurez à nouveau la récupération.

Le refus révoque le gardien et lève tout gel en cours. Il doit prendre effet avant la fin de la récupération.

En mode **Protégé**, le gardien peut geler les paiements une seule fois pendant 7 jours par une action distincte. Ce gel vide la file d’attente. Les deux clés permettent ensemble de remplacer ou de révoquer le gardien pendant le gel. Le gel ne peut pas être prolongé. Les deux clés doivent autoriser l’action **Réactiver le gel** pour que le gardien puisse à nouveau l’utiliser. La réactivation annule toute demande de récupération en cours.

Le gel de 7 jours et la demande de récupération ont des échéances distinctes. À la fin du gel, les règles de paiement habituelles s’appliquent à nouveau. Si la demande expire, le gardien doit en soumettre une nouvelle. Aucune de ces échéances ne modifie vos clés ni ne réactive le gel.

## Alertes de Guardian

Les alertes facultatives de Sysnode peuvent arriver en retard. Sysnode ne peut ni approuver une demande, ni geler les paiements, ni récupérer votre compte. Vérifiez les échéances dans Pali. Gardez votre phrase de récupération secrète.
