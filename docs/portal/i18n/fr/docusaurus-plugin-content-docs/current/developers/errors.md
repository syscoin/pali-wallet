---
title: Erreurs
---

```js
try {
  await paliEvm.request({
    method: 'eth_requestAccounts',
  });
} catch (error) {
  switch (error.code) {
    case 4001:
      console.log('User rejected the request.');
      break;
    case 4100:
      console.log('The dapp is not authorized.');
      break;
    case 4200:
      console.log('The method is unsupported.');
      break;
    default:
      console.error(error);
  }
}
```

## Catégories courantes

| Code | Signification |
| --- | --- |
| `4001` | L'utilisateur a rejeté la requête. |
| `4100` | Compte ou méthode non autorisé. |
| `4101` | La méthode n'est disponible que pour une autre famille de chaînes. |
| `4200` | Méthode non prise en charge. |
| `4900` | Provider déconnecté. |
| `4901` | Provider déconnecté de la chaîne demandée. |
| `5710` | La chaîne du bundle EIP-5792 n'a pas de RPC configuré dans le wallet (`wallet_getCallsStatus` / `wallet_showCallsStatus`). |
| `5720` | Cet identifiant de lot a déjà été utilisé. Vérifiez l’état de l’envoi précédent. |
| `5730` | Identifiant de bundle EIP-5792 inconnu dans `wallet_getCallsStatus` / `wallet_showCallsStatus`. |

Voir [Codes d'erreur](../reference/error-codes.md) pour la référence plus longue.

## Réessayer des demandes interrompues

Un délai dépassé, une fenêtre d’approbation fermée ou une connexion perdue ne prouvent pas toujours qu’une transaction n’a jamais été soumise. Avant de demander une autre signature ou un autre envoi, vérifiez tout hash de transaction connu, l’historique des transactions ou l’état du lot. Une diffusion dont l’envoi a été confirmé par le fournisseur reste réussie même si une mise à jour ultérieure de l’historique local échoue.

Pali ne prend en charge ni `eth_sign` ni `eth_signTransaction`. N’utilisez [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) que si le compte Frame connecté indique qu’il prend en charge l’exécution atomique. En cas d’erreur `4200`, arrêtez le processus et affichez l’erreur à l’utilisateur.
