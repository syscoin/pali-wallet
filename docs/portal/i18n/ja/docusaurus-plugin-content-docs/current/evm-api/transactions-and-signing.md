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

Ethereum（1）と NEVM（57 または 5700）では、接続済みのサイトから通常のアカウントにトランザクションの送信やメッセージの署名を依頼できます。リクエストごとに内容を確認してください。zkSYS（5757、57057）では、通常のアカウントは dapp 経由でトランザクションに署名したり、転送したりできません。57、5700、5757 で Frame プロファイルが有効な場合は、内容を確認した呼び出し、SIWE、一部の型付きメッセージに対応します。アカウントのデプロイ前は検証側で ERC-6492 に対応する必要があります。デプロイ後は ERC-1271 を使用してください。鍵をローテーションすると、それまでの署名は無効になります。

単一のトランザクションには `eth_sendTransaction`、メッセージには `personal_sign`、構造化データには `eth_signTypedData_v4` を使用します。トークンの利用許可とブリッジ経由の送金は個別に承認する必要があります。

Ethereum と NEVM では、接続済みの dapp は Pali 拡張機能の `eth_sendRawTransaction` で署名済みのトランザクションを転送できます。Pali は署名を追加しません。ノードがトランザクションを拒否する場合もあります。

Pali は `eth_sign` と `eth_signTransaction` に対応していません。接続中の Frame アカウントがアトミック実行に対応していることを確認した場合に限り、[`wallet_sendCalls`](../evm-api/wallet-send-calls.md) を使用してください。エラー `4200` が発生したら処理を停止し、ユーザーにエラーを表示してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
