---
title: Paliスマートアカウント
---

Paliスマートアカウントは、Paliがユーザーのために作成・接続・操作できるコントラクトアカウントです。一般ユーザーには通常のウォレットのように見えます。内部ではモジュール式で、validatorが承認を行い、executorが復元などの機能を追加します。

## シンプルな考え方

- 1つのアカウントアドレスが資産を保持し、dappにもそのアドレスが見えます。
- スマートアカウントは ECDSA、SLH-DSA、またはインストール済みのバリデータを組み合わせたしきい値方式で承認します。
- Guardian recoveryは遅延後に active validator を置き換えられます。
- `wallet_sendCalls` は複数の call を1つの atomic action として実行できます。

## 技術モデル

`PaliSmartAccount` は call を実行し、ERC-7579風のモジュールで署名を検証します。`PaliSmartAccountFactory` は deterministic address を導出してアカウントを deploy します。Paliは内部でERC-4337風の encoding を使い、EIP-1271でcontract signatureを検証します。ファクトリが初期バリデータとして受け付けるのは ECDSA と SLH-DSA です。最後にインストールしたものが有効になります。Pali はウォレットの ECDSA 鍵でアカウントをデプロイし、必要に応じて選択したバリデータに切り替えます。

## 2つの役割: validatorが署名し、guardianが復元する

ERC-7579はモジュールの役割を分離しており、Paliはこの分離を意図的に活用しています。

- **Validator**は、ECDSA、composite policyなど、通常のアカウント承認の署名を検証します。
- **Executor**は、インストール済みモジュールを通じてアカウントの操作を実行できます。Paliのguardianモジュールには設定した閾値と待機時間が必要です。ウォレットの案内付きフローは有効なvalidatorを置き換えますが、オンチェーンモジュールはそのUI操作だけに限定されていません。

したがってguardianは、アカウントに対する遅延付きの権限を持ちます。閾値を満たすguardianが侵害されると、制御や資金が危険になります。現在の所有者は待機中に対応できますが、悪意のある実行より前に保護操作を確定させる必要があります。[ガーディアン復旧](../users/smart-account-validators)を参照してください。

## Composite署名policy

composite validatorは子validatorをthresholdの下で組み合わせ、1つのアカウントをpolicyエンジンに変えます。

- **1-of-N** — 設定済みバリデータのいずれか一つが承認します。
- **t-of-N** — 定足数の承認が必要です。共有トレジャリー、デスク、チーム管理アカウントに自然な形です。
- **N-of-N** — 設定されたすべてのvalidatorの承認が必要です。最大限の保証が必要なアカウント向けです。

現在のPaliは、ローカルで利用可能な組み込みの子validatorの承認を閾値まで集めます。このバージョンでは、入れ子のcompositeや外部・別デバイスからの承認収集はサポートしていません。guardian recoveryは有効なvalidator policyから独立しています。

## Validatorの俊敏性とポスト量子への備え

スマートアカウントは ECDSA、SLH-DSA、またはインストール済みのバリデータを組み合わせたしきい値方式で承認します。対応するオンチェーンモジュールがデプロイ済みで、必要なローカル鍵や認証情報が利用可能であることが必要です。交換可能なモジュールにより、将来の署名方式も同じアカウントアドレスで導入できます。バリデーターを変更しても、資金、履歴、連携は移動しません。

guardianモジュールは、通常のアドレスのECDSA承認とコントラクトアカウントのERC-1271承認を検証します。Paliは、ローカルの鍵ベースのguardianと、署名可能なデプロイ済みローカルのスマートアカウントguardian（SLH-DSAを含む）を利用できます。ローカルで署名できない外部guardianには外部の承認フローが必要です。

## 企業・チーム向け

チームでの承認には ECDSA または複合ポリシーを、待機期間を設けた復旧にはガーディアンを利用できます。デプロイと実行の費用を支払うアカウントに資金を用意してください。deploymentとexecutionのためにgas payerにも資金が必要です。

外部ECDSA ownerをdappが要求した場合、Paliは明示的に警告します。そのアドレスは将来のアカウント操作を承認できるためです。

## Dappメソッド

```js
const account = await window.ethereum.request({
  method: 'wallet_prepareSmartAccount',
  params: [{ label: 'Trading account' }],
});
```

`authenticator` を省略すると、Pali はウォレットの ECDSA 鍵を使用します。

## 対応ネットワーク

Paliスマートアカウントは、Paliが参照するアドレスにPali factoryとmodulesが存在する互換EVMチェーンで利用できます。これはPaliが運用するチェーンに限定されません。アクティブなチェーンがcanonical CREATE2 deployerを提供している場合、Paliは不足しているスマートアカウント設定をウォレット内でデプロイできます。Pali Settingsを開き、Advancedに移動し、**Smart account setup** のDeployボタンを使ってください。

## ユーザーによるコントロール

ユーザーは承認前に、リクエスト元のサイト、アカウントのラベル、要求されたauthenticator、外部ECDSA ownerアドレスを確認できます。スマートアカウントがdappに接続される前に、Paliはデプロイ、モジュールのインストール、確認の進行状況を表示します。

## 標準仕様の参考

- [ERC-4337 account abstraction](https://eips.ethereum.org/EIPS/eip-4337)
- [ERC-7579 modular smart accounts](https://eips.ethereum.org/EIPS/eip-7579)
- [ERC-1271 contract signature validation](https://eips.ethereum.org/EIPS/eip-1271)
