---
title: Frames et alertes des gardiens
---

## Transactions Frame

Une Frame sépare l’autorisation du compte, le paiement des frais et l’exécution. Pali peut consulter les reçus sur les réseaux compatibles. Cette version ne propose pas de signer des Frames sur les réseaux publics via Envoyer, une dapp utilisant le fournisseur injecté ou WalletConnect.

Pour déplacer des fonds depuis un ancien compte ECDSA, utilisez Envoyer dans le portefeuille sur un réseau compatible. Vérifiez la destination par un autre moyen, puis contrôlez le réseau et les frais. L’ancien compte signe le transfert.

## Protection prévue avec Guardian

Guardian protégera votre compte Frame sur zkSYS sans changer son adresse. Vous pourrez exiger une seconde clé pour les paiements et fixer un délai d’attente. Confirmer la nouvelle clé est gratuit et ne déplace aucun fonds. L’activation de la protection fait l’objet d’une transaction distincte avec des frais de réseau.

Le gardien que vous choisissez pourra bloquer les paiements immédiatement. La récupération change la personne qui contrôle le compte sans déplacer les fonds. La récupération doit se terminer avant l’expiration de la demande.

- **Consentement obligatoire.** Le gardien doit obtenir votre accord avec une clé de paiement encore disponible et attendre la fin du délai de récupération.
- **Consentement facultatif.** Après le délai de paiement, une seule clé suffit pour donner votre accord. Le gardien peut terminer seul une fois les deux délais écoulés successivement depuis la demande, même si vous avez perdu toutes vos clés de paiement.

Si le consentement est facultatif, vous pourrez révoquer le gardien et débloquer les paiements une fois le délai de paiement écoulé depuis le blocage. Il vous faudra la clé du titulaire ou les deux clés si vous avez activé la seconde. La révocation doit prendre effet avant la fin de la récupération.

Pali utilise le compte du gardien pour terminer la récupération. Si le gardien se déconnecte après l’avoir lancée, tout compte peut payer les frais et soumettre la même demande directement au contrat dès que toutes les conditions sont remplies et avant son expiration. La personne qui paie les frais ne peut pas modifier les nouvelles clés.

## Alertes des gardiens

Les alertes facultatives de Sysnode peuvent arriver en retard. Sysnode ne peut ni approuver une demande, ni bloquer les paiements, ni récupérer votre compte. Vérifiez l’adresse et les échéances dans Pali. Gardez votre phrase de récupération secrète.
