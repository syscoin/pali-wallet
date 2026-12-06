---
title: Récupération et sauvegardes
---

Les sauvegardes sont importantes parce que Pali est non dépositaire. Le portefeuille ne peut pas récupérer pour vous une phrase de récupération, un mot de passe, une clé privée ou un secret d'authenticator passkey.

## Sauvegarde de la phrase de récupération

Notez la phrase de récupération de votre portefeuille et gardez-la hors ligne. Toute personne qui possède la phrase de récupération peut contrôler les comptes dérivés.

## Mot de passe de déverrouillage

L’option **Suggérer un mot de passe mémorisable** crée un mot de passe de déverrouillage, pas votre phrase de récupération secrète. Enregistrez-le dans votre gestionnaire de mots de passe.

## Sauvegardes des notes privées

Avant de récupérer, oublier, effacer ou remplacer un portefeuille, sauvegardez chaque note privée séparément tant qu’il est déverrouillé et que vous connaissez encore son mot de passe. Dans Confidentialité, choisissez **Afficher pour sauvegarder** pour chaque note enregistrée et gardez la sauvegarde secrète : quiconque la possède peut retirer. La phrase de récupération ne recrée pas les notes générées aléatoirement et la récupération supprime les notes privées enregistrées. Si le mot de passe est déjà oublié, vous ne pouvez pas utiliser Pali pour révéler les anciennes notes chiffrées et créer une nouvelle sauvegarde avant la récupération.

## Si vous oubliez le mot de passe

Sur l’écran verrouillé, sélectionnez **Mot de passe oublié ? Récupérez avec la phrase**, saisissez la phrase de récupération secrète de ce portefeuille et choisissez un nouveau mot de passe. L’ancien mot de passe n’est pas nécessaire. Une autre phrase est refusée avant la réinitialisation du portefeuille.

Le parcours actuel recrée le premier compte HD dérivé de la phrase de récupération. Ajoutez à nouveau les autres comptes dérivés dans leur ordre de dérivation d’origine. La récupération ne déplace pas vos fonds.

Votre phrase ne peut pas déchiffrer les clés importées séparément et chiffrées avec le mot de passe oublié ; conservez leurs propres sauvegardes. Reconnectez les portefeuilles matériels. Les paramètres personnalisés et la configuration des comptes intelligents nécessitent leurs propres enregistrements ou sauvegardes et ne sont pas garantis par la seule récupération avec la phrase.

Si la récupération échoue, vérifiez votre phrase et réessayez. Si le problème persiste, redémarrez votre navigateur. Ne supprimez jamais les données du portefeuille pour contourner une erreur de fonctionnement.

## Déverrouillage local par clé d’accès

Un service du navigateur indisponible, un problème de stockage ou une fonctionnalité cryptographique non prise en charge peuvent empêcher le déverrouillage sans que votre mot de passe soit incorrect. Lisez l’erreur, rétablissez le service ou la connexion nécessaires, puis réessayez de déverrouiller le portefeuille. Ne supprimez pas et ne réimportez pas le portefeuille pour contourner une erreur de fonctionnement. Les erreurs de fonctionnement ne comptent pas comme des tentatives de mot de passe échouées.

Une fois le mot de passe défini, une clé d’accès permet de déverrouiller cette installation de l’extension Pali. Pour restaurer le portefeuille sur un autre appareil, conservez la phrase de récupération et des sauvegardes distinctes des clés importées et des notes privées.

## Récupérer des comptes intelligents

Si vous ne pouvez pas vérifier le nombre total de signatures effectuées avec une clé SLH-DSA restaurée, [passez à une nouvelle clé](./post-quantum-signer) avant de reprendre les signatures courantes avec SLH-DSA.

La récupération des comptes intelligents Pali dépend des modules installés. Un module de récupération par gardiens peut remplacer le validateur actif après le délai de verrouillage configuré si le seuil requis de gardiens signe l’intention de récupération. Le parcours de récupération peut :

1. Reconstruire les enregistrements déterministes des comptes Pali à partir des métadonnées du portefeuille.
2. Utiliser la récupération par gardiens lorsque le validateur actif doit être remplacé.
3. Ignorer les comptes déjà présents dans le portefeuille.
4. Afficher les comptes récupérables avec des indications de solde et d’activité lorsqu’elles sont disponibles.
5. Importer les comptes sélectionnés par l’utilisateur.

## Création par une dapp et récupération du portefeuille

Lorsqu’une dapp appelle `wallet_prepareSmartAccount`, Pali crée un compte intelligent et enregistre localement des métadonnées durables une fois le déploiement et toute configuration de validateur demandée terminés.

Si un compte intelligent existe sur la chaîne mais est absent localement, utilisez le parcours de récupération du portefeuille de Pali. Pali ignore les comptes déjà présents et laisse l’utilisateur choisir lesquels importer parmi les comptes restants.

:::tip Guide actuel de récupération par gardiens

Le [guide complet](./smart-account-validators#guardian-recovery-guide) explique la configuration, le lancement, la finalisation et **Disable guardian recovery**. Les nouvelles politiques proposent 3 ou 7 jours d’attente ; 10 minutes est réservé aux testnets connus. La désactivation confirmée exige la méthode d’approbation actuelle et du gas, invalide les récupérations en attente et supprime cette voie de récupération, mais n’annule pas une récupération finalisée. En cas de transaction incertaine, vérifiez d’abord son état on-chain.

Pour recevoir les alertes facultatives par e-mail du service externe Sysnode, connectez-vous à [Compte Sysnode → Alertes de récupération](https://sysnode.info/account#recovery-alerts) avec une adresse e-mail vérifiée, connectez le compte intelligent déployé et approuvez la signature dans le portefeuille. Les clés de signature restent dans votre portefeuille. Un e-mail ne peut pas annuler une récupération.

Les alertes par e-mail peuvent arriver en retard ou ne pas être livrées. Vous pouvez vérifier l’état de la récupération directement dans Pali.

:::

## Écrans de récupération

Ces captures présentent l’interface en anglais et des comptes d’exemple. Les libellés et les réseaux peuvent être différents dans votre portefeuille.

### Choisir un gardien

<figure>
  <a className="pali-media-link" href="/img/screens/settings-smart-account-recover.png" target="_blank" rel="noreferrer">
    <img src="/img/screens/settings-smart-account-recover.png" alt="Adresse du gardien et choix du délai de récupération dans Pali" />
  </a>
  <figcaption>Choisissez l’adresse du gardien et le délai avant d’approuver la configuration. L’option de 10 minutes affichée concerne les testnets ; les nouvelles politiques de production proposent 3 ou 7 jours.</figcaption>
</figure>

### Vérifier la suppression de la récupération

<figure>
  <a className="pali-media-link" href="/img/screens/guardian-recovery-disable.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/guardian-recovery-disable.png" alt="Confirmation Pali pour désactiver la récupération par gardiens" />
  </a>
  <figcaption>Vérifiez le compte, le réseau et l’avertissement avant de confirmer. Cette action supprime la récupération par gardiens on-chain ; elle ne désactive pas seulement les e-mails.</figcaption>
</figure>

### Vérifier la surveillance des alertes

<figure>
  <a className="pali-media-link" href="/img/screens/sysnode-recovery-enrollment.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/sysnode-recovery-enrollment.png" alt="Compte lié aux alertes de récupération Sysnode en attente des premières vérifications de la chaîne" />
  </a>
  <figcaption>Sysnode affiche l’état de récupération et de surveillance de chaque compte lié. Dans cet exemple, la vérification de l’historique de la chaîne est encore en cours.</figcaption>
</figure>
