# Moving existing EVM balances to a Frame account

On supported networks, choose **Add account → Legacy ECDSA** on either client.
The existing account-0 address is kept, and new legacy accounts use the
original seed and address order. Recreating that same account does not require
an index field. Frame keys are not allocated out of the legacy HD account map.

Use the wallet's Send flow to transfer funds from the legacy address to a
PQ Frame address on the same network. Verify the recipient and network before
sending. The legacy account pays the normal transfer fee. The Frame receives
the funds without granting the old key any signing authority.

For existing accounts, use the wallet’s Send screen to move funds. A site
connection does not migrate a balance. Once Pali registers a Frame deployment
for NEVM (57 or 5700), a site connecting to a phrase-backed HD account on
that network asks you to share the separate Frame address. Check the address
again after changing networks.

Connected sites can continue to request ordinary account reviews on Ethereum.
On zkSYS (5757 or 57057), Pali refuses ECDSA signing. See the
[Frame site connection policy](pq-launch-account-policy.md#site-transactions)
for the separate type-6 path and its registration requirements.
