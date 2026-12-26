---
title: Frames et alertes des gardiens
---

## Transactions Frame

Une Frame sépare l’autorisation, le paiement des frais et l’exécution. Pali peut consulter les reçus sur les réseaux compatibles. La signature de Frames zkSYS et la configuration de Guardian ne sont pas encore disponibles sur les réseaux publics. Seule l’interface de Pali permet de gérer Guardian et les clés de paiement. Les dapps ne peuvent pas demander de modification.

Pour déplacer des fonds depuis un ancien compte ECDSA, utilisez Envoyer dans le portefeuille sur un réseau compatible. Vérifiez la destination par un autre moyen, puis contrôlez le réseau et les frais. L’ancien compte signe le transfert.

## Protection des paiements

Vous conservez votre adresse zkSYS et votre solde. Vous pouvez configurer séparément la protection des paiements et la récupération.

En mode **Standard**, la clé du titulaire suffit pour payer. En mode **Protégé**, il faut toujours les deux clés de paiement, même sans délai. Si vous fixez un délai, mettez d’abord le paiement en attente. Une fois le délai écoulé, vous avez 7 jours pour le valider avec les deux clés.

Si vous mettez en attente **1 SYS pour Alice**, seul ce paiement peut être approuvé. Pour modifier le montant ou le destinataire, annulez la demande avec les deux clés ou laissez-la expirer. Une nouvelle demande relance le délai.

<details>
<summary>« Transaction confirmed » signifie-t-il que j’ai payé ?</summary>

Vérifiez l’action sur le reçu. Ces écrans de Pali en anglais montrent un paiement de test.

<figure className="payment-receipts">
  <figcaption><strong lang="en">Queue · Send</strong> Le titulaire a mis la demande en attente. Alice n’a encore rien reçu.</figcaption>
  <img src="/img/screens/protected-queued.png" width="410" height="221" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Available → Release by</strong> Validez le paiement avec les deux clés pendant cette période. L’envoi ne se fait jamais automatiquement.</figcaption>
  <img src="/img/screens/protected-window.png" width="410" height="253" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Send</strong> Le paiement a été effectué. Vérifiez le destinataire et le montant sur ce reçu.</figcaption>
  <img src="/img/screens/protected-sent.png" width="410" height="149" alt="" loading="lazy" />
</figure>

Dans **Détails de vérification**, comparez la valeur complète de <span lang="en">Release digest</span> sur <span lang="en">Queue · Send</span> avec <span lang="en">Queued digest</span> pendant le délai et <span lang="en">Transaction digest</span> sur <span lang="en">Send</span>. Si les valeurs diffèrent, n’approuvez pas le paiement. Le champ <span lang="en">Transaction digest</span> de <span lang="en">Queue · Send</span> identifie la demande de mise en attente.

</details>

**Vous avez perdu le téléphone qui sert à approuver les paiements ?** En mode Protégé, si la récupération exige une clé, votre gardien propose deux nouvelles clés. Après le délai, la clé du titulaire sur votre autre appareil suffit pour terminer la récupération à la même adresse. À elle seule, cette clé ne permet pas de payer.

[Comparer les quatre options sans connecter de portefeuille (en anglais)](https://docs.syscoin.org/tools/guardian.html)

- **Dans ce portefeuille** — Choisissez une clé distincte du même compte ou un autre compte Pali local. Ils partagent votre phrase de récupération.
- **Avec une autre personne** — Montrez votre QR code d’association. Dans son portefeuille Pali, cette personne choisit **Approuver pour un autre compte** et scanne le code. Scannez en retour sa carte d’approbation. Comparez l’adresse et la clé sur les deux écrans. Montrez ensuite le QR code de configuration et scannez la confirmation de cette personne. Chaque paiement protégé nécessitera son accord.

Dans les deux cas, Pali exige une nouvelle signature SHRINCS sans état avec la clé d’approbation pour confirmer les réglages. Cette vérification gratuite n’autorise aucun paiement, n’exporte aucune clé privée et n’ajoute aucune preuve supplémentaire sur la blockchain. L’activation fait l’objet d’une transaction distincte avec des frais de réseau.

## Options de récupération

Choisissez un autre compte Pali de confiance ou scannez le QR code du gardien. Le gardien lance la récupération en proposant de nouvelles clés.

<div className="guardian-matrix">

| Action | Standard | Protégé |
| --- | --- | --- |
| Finir si une clé est requise | Titulaire | L’une des deux clés |
| Finir sans clé de paiement | Gardien | Gardien |
| Refuser | Titulaire | Les deux clés |

</div>

Si vous effectuez un paiement pendant la récupération, les clés de signature peuvent changer. Vérifiez quelle clé Pali vous permet encore d’utiliser. Si Pali indique que les clés de remplacement sont obsolètes, laissez la demande expirer, puis préparez une nouvelle proposition dans le portefeuille de réception.

En mode **Clé requise**, perdre toutes vos clés de paiement rend la récupération impossible. En mode **Gardien seul**, le gardien peut prendre le contrôle du compte sans votre accord. Une fois le délai écoulé, toute personne peut soumettre cette même demande sans la modifier, avant son expiration.

## Délais et gel d’urgence

La demande laisse les paiements actifs et conserve ceux en attente. Un compte standard ne permet pas de geler les paiements. Une personne qui vole la clé du titulaire peut donc encore dépenser les fonds.

Le délai de paiement éventuel précède le délai de récupération. Deux délais de 48 heures donnent 4 jours d’attente. Comparez les clés proposées à celles du portefeuille de destination. Terminez la récupération pendant la période qui suit. Elle installe les nouvelles clés et vide la file d’attente. Si une clé est requise, l’action **Approuver et récupérer** effectue ces deux opérations en une seule transaction. Après la récupération, un compte protégé conserve son gardien. Pour un compte standard, configurez à nouveau la récupération.

En mode **Protégé**, le gardien peut geler les paiements une seule fois pendant 7 jours par une action distincte. Ce gel vide la file d’attente. Les deux clés permettent ensemble de remplacer ou de révoquer le gardien pendant le gel. Le gel ne peut pas être prolongé. Les deux clés doivent autoriser l’action **Réactiver le gel** pour que le gardien puisse à nouveau l’utiliser. La réactivation annule toute demande de récupération en cours.

Si les deux actions commencent au jour 0 avec les délais par défaut du mode Protégé, vous pouvez terminer la récupération du jour 4 au début du jour 11. Le gel prend fin au jour 7. Si la demande commence trois jours après le gel, les deux périodes ne se chevauchent plus.

Le gel de 7 jours et la demande de récupération ont des échéances distinctes. À la fin du gel, les règles de paiement habituelles s’appliquent à nouveau. Si la demande expire, le gardien doit en soumettre une nouvelle. Aucune de ces échéances ne modifie vos clés ni ne réactive le gel.

En mode Protégé, changer de gardien exige normalement les deux clés et le délai habituel. Les deux clés permettent de refuser immédiatement une récupération. En mode Standard, la clé du titulaire suffit. Annuler un paiement ne met pas fin à la récupération.

Le refus révoque le gardien et lève tout gel en cours. Il doit prendre effet avant la fin de la récupération.

## Alertes de Guardian

Les alertes facultatives de Sysnode peuvent arriver en retard. Sysnode ne peut ni approuver une demande, ni geler les paiements, ni récupérer votre compte. Vérifiez les échéances dans Pali. Gardez votre phrase de récupération secrète.
