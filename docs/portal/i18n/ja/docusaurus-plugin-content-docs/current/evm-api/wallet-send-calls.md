---
title: EIP-5792
---

NEVM（57）、Tanenbaum（5700）、zkSYS（5757）では、ネットワークプロファイルが有効な場合、接続中の Frame アカウントで複数の呼び出しを実行順にまとめ、1 件のトランザクションとして確認できます。選択したアカウントの対応機能を毎回確認してください。通常のアカウントや Frame プロファイルがない環境では、バッチを送信できません。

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

宛先アドレスを明示した呼び出しを 1～8 件指定します。calldata の合計は 24 KiB までです。ガス上限によっては件数がさらに制限されます。各呼び出しには `to`、`data`、`value` を指定できます。手数料、デプロイ、鍵のローテーションは Pali が処理します。登録済みの NEVM ブリッジ操作には専用の手順を使用してください。

## 呼び出しの戻り値

元のトークン呼び出しを Pali に送信します。ネイティブ通貨の `value` がゼロの次の呼び出しでは、Pali は Frame アカウントの `executeChecked(address,bytes)` を内部で使用します。トークンコントラクトの呼び出し元は引き続きそのアカウントです。

- `transfer(address,uint256)` と、Permit2 への利用許可を設定または取り消すトークンの `approve`。
- 同じトークンで `approve(spender, n)` → `spender` の呼び出し → `approve(spender, 0)` と連続する場合の両端の承認処理（`n > 0`）。

それ以外の単独の承認と `transferFrom` は ERC-721 とセレクターが共通のため、自動確認の対象外です。確認対象の呼び出しは ABI 形式の `true` を正確に 32 バイトで返す必要があります。いずれかの呼び出しがリバートした場合や、確認対象の戻り値が `false`、空、不正な形式の場合、アプリの呼び出しはすべて取り消され、利用許可額は実行前の状態に戻ります。手数料と鍵のローテーションは有効なまま残る場合があります。

## Permit2 と Universal Router

新たに利用許可を設定してスワップする場合、次の 5 件を連続して指定します。

トークンで Permit2 を承認 → Permit2 でルーターを承認 → スワップ → Permit2 でルーターの承認を取り消す → トークンの許可額をゼロにする。

両方の許可額を入力額と一致させます。Permit への署名は不要です。Pali は入力額が固定で、正の最小受取額と呼び出し元アカウントを受取人に指定した V2 または V3 の必須コマンドを 1 件だけ受け付けます。スワップ期限と Permit2 の有効期限は現在のブロック時刻から 30 分以内に設定し、内容を確認してください。有効期限はスワップ期限以降にするか、実行ブロックの時刻を示す `0` を指定します。ルーターが内部エラーを伝えない場合もあるため、コントラクトのアドレスと残りの許可額を確認してください。

## ステータス

新しい 16 進数の ID を指定し、送信前に保存してください。バージョン 2 では `{ id }` が返されます。同じオリジン、アカウント、ネットワークから `wallet_getCallsStatus` に `params: [id]` を指定して定期的に呼び出します。ステータス `100` は処理中、`200` はブロックに取り込まれて実行成功、`500` はアプリケーションの呼び出し全体がリバートしたことを示します。確定前はブロックへの取り込み状況が変わることがあります。応答が届かなかった場合や ID 重複エラー `5720` が表示された場合は、再度署名を依頼する前に状態を確認してください。状態の照会によってトランザクションが再送信されることはありません。

Frame では、要求した呼び出しがすべてロールバックされた場合に `500` を返します。[ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) が例外として挙げるのはガス代のみです。これらのネットワークでは、呼び出し前に nonce が増加し、所有者の鍵が更新されます。初回のアカウントのデプロイも維持されます。鍵の更新により、未使用の ERC-1271 署名は無効になります。既存の利用許可は別途確認してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
