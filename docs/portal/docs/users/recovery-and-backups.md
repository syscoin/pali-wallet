---
title: Recovery and backups
---

Backups matter because Pali is non-custodial. The wallet cannot recover a seed phrase, password, private key, or passkey authenticator secret for you.

## Seed phrase backup

Write down your wallet seed phrase and keep it offline. Anyone with the seed phrase can control the derived accounts.

## Updating from v4

Update the existing extension in the same browser profile. The v4 → v5 upgrade keeps saved accounts, including separately imported private keys. Installing a separate extension or restoring only the seed phrase does not transfer those imported keys.

## Unlock password

The optional **Suggest a memorable password** action creates an unlock password, not your Secret Recovery Phrase. Save it in your password manager.

## If you forget the password

On the extension's locked screen, select **Forgot password? Recover with seed**, enter this wallet's Secret Recovery Phrase, and choose a new password. The old password is not required. A different phrase is refused before any wallet data is changed.

With the saved wallet data intact, this flow preserves supported saved accounts, their derivation indexes, settings and signing records. Imported accounts are retained when their saved encrypted recovery copies are available. If required recovery data is missing or unsupported, recovery stops and preserves the existing wallet. Recovery does not move your funds.

Back up imported keys separately. A recovery phrase restores accounts derived from that phrase.

If recovery fails, check your phrase and retry. If it keeps failing, restart your browser. Never clear wallet storage to work around an operational error.

## Local passkey unlock

After setting a password, you can enable passkey unlock for this extension installation. A synced passkey alone cannot restore the wallet on another device. Keep your recovery phrase and separate backups for imported keys.

[Frames and guardian alerts](../users/frames-and-guardians.md)
