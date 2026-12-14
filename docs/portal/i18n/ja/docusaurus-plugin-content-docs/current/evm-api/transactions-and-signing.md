---
title: EVM リクエスト
---

`window.ethereum` を使い、サイトの接続やネットワークの切り替え、残高やレシートの確認ができます。

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Ethereum（1）と NEVM（57 または 5700）では、接続済みのサイトから通常のアカウントにトランザクションの送信やメッセージの署名を依頼できます。リクエストごとに内容を確認してください。zkSYS ではこの ECDSA 署名方式を利用できません。

単一のトランザクションには `eth_sendTransaction`、メッセージには `personal_sign`、構造化データには `eth_signTypedData_v4` を使用します。トークンの利用許可とブリッジ経由の送金は個別に承認する必要があります。

接続済みの dapp は `eth_sendRawTransaction` で署名済みのトランザクションを送信できます。Pali は署名を加えずに、そのデータを選択中の EVM ノードに転送します。ノードがトランザクションを拒否する場合もあります。

Pali は `eth_sign`、`eth_signTransaction`、`wallet_sendCalls` による新しい一括呼び出しに対応していません。エラー `4200` が発生したら処理を停止し、ユーザーにエラーを表示してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
