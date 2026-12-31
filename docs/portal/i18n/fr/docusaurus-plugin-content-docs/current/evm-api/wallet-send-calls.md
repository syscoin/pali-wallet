---
title: EIP-5792
---

Sur NEVM (57), Tanenbaum (5700) et zkSYS (5757), si le profil réseau de votre compte Frame connecté est activé, vous pouvez examiner un groupe ordonné d’appels à exécuter en une seule transaction. Vérifiez à chaque fois les fonctionnalités du compte sélectionné. L’envoi d’un lot est impossible avec un compte ordinaire ou en l’absence du profil Frame.

```js
async function sendBatch(account, calls, id) {
  const rpc = (method, params) => window.ethereum.request({ method, params });
  const chainId = await rpc('eth_chainId', []);
  const caps = await rpc('wallet_getCapabilities', [account, [chainId]]);
  if (caps[chainId]?.atomic?.status !== 'supported') {
    throw new Error('Atomic calls unavailable');
  }
  return rpc('wallet_sendCalls', [{
    version: '2.0.0', from: account, chainId, id, atomicRequired: true, calls,
  }]);
}
```

Fournissez entre un et huit appels avec des adresses de destination explicites et un total maximal de 24 Kio de données d’appel. Les limites de gas peuvent réduire le nombre d’appels possibles. Chaque appel accepte les champs `to`, `data` et `value`. Pali gère les frais, le déploiement et la rotation des clés. Pour les opérations enregistrées du pont NEVM, utilisez la procédure dédiée.

## Résultats des appels

Envoyez les appels d’origine à Pali. Pour les appels suivants dont le champ `value` en monnaie native vaut zéro, Pali utilise en interne `executeChecked` du compte Frame. Le compte reste l’appelant du contrat du jeton.

- `transfer(address,uint256)` et les appels à `approve` du jeton qui accordent ou retirent une autorisation à Permit2.
- Les deux appels à `approve` pour le même jeton dans la séquence consécutive `approve(spender, n)` → appel à `spender` → `approve(spender, 0)` avec `n > 0`.

Les autres autorisations isolées et `transferFrom` partagent leurs sélecteurs avec ERC-721 et ne sont pas vérifiés automatiquement. Les appels vérifiés doivent renvoyer exactement 32 octets encodant `true` selon l’ABI. Si un appel échoue par revert ou qu’un appel vérifié renvoie `false`, une réponse vide ou mal formée, tous les appels de l’application sont annulés et les autorisations antérieures rétablies. Les frais et la rotation des clés peuvent rester en vigueur.

## Permit2 et Universal Router

Pour un échange avec de nouvelles autorisations, fournissez cinq appels consécutifs dans cet ordre.

Autoriser Permit2 sur le jeton → autoriser le routeur dans Permit2 → échanger → révoquer le routeur dans Permit2 → remettre à zéro l’autorisation du jeton.

Les deux autorisations doivent correspondre au montant exact en entrée. Aucune signature de permis n’est nécessaire. Pali accepte une seule commande obligatoire V2 ou V3 à entrée exacte avec un minimum de sortie positif pour le compte appelant. Vérifiez l’échéance de l’échange et l’expiration dans Permit2. Elles doivent se situer dans les 30 minutes suivant le bloc actuel. L’autorisation doit couvrir l’échéance ou utiliser `0` pour l’horodatage du bloc d’exécution. Vérifiez les adresses et les autorisations restantes. Un routeur peut masquer une erreur interne.

## Statut

Fournissez un nouvel identifiant hexadécimal et enregistrez-le avant l’envoi. La version 2 renvoie `{ id }`. Interrogez régulièrement `wallet_getCallsStatus` avec `params: [id]` en utilisant la même origine, le même compte et le même réseau. Le statut `100` indique que le lot est en attente, `200` que la transaction a été incluse avec succès et `500` que l’exécution du groupe d’appels a été annulée. L’inclusion peut changer avant la finalité. Si la réponse est perdue ou si l’erreur `5720` signale un identifiant déjà utilisé, vérifiez l’état du lot avant de demander une autre signature. La consultation de l’état ne rediffuse jamais la transaction.

Même après la suppression du statut, le même site et le même expéditeur ne peuvent pas réutiliser cet identifiant sur cette installation. `400` indique qu’une autre transaction Frame signée localement a consommé le même nonce. Pali examine jusqu’à huit transactions et leur finalité via le fournisseur RPC. Si les données sont incomplètes ou si le remplacement a été signé sur un autre appareil, le statut peut rester à `100`. Consultez l’historique du compte avant de signer à nouveau.

Si le reçu de la transaction de remplacement disparaît, le statut reste à `400` tant que le bloc canonique confirme son inclusion. Si ce bloc est absent ou contredit les données enregistrées, la vérification échoue.

Frame renvoie `500` lorsque tous les appels demandés ont été annulés. [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) ne cite que les frais de gas comme exception. Sur ces réseaux, le nonce augmente et la clé du propriétaire change avant les appels. Le déploiement initial du compte est également conservé. La rotation invalide les signatures ERC-1271 en attente. Vérifiez séparément les autorisations existantes.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
