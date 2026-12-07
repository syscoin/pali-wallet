/** Typed protocol capabilities shared by extension discovery and native session admission. */
export const sentryDappCapabilities = (
  shrincsOwner = false,
  hdRegistration = false
) => ({
  version: 1,
  operations: [
    'register',
    'updateService',
    'updateRegistrar',
    'registerOperator',
    'rotateOperator',
    'revoke',
  ],
  linkNode: true,
  fundedRegistration: true,
  boundCollateralRegistration: true,
  selectedFundingRegistration: true,
  collateralRollover: true,
  rolloverCollateralInputScripts: ['p2wpkh'],
  governanceVote: {
    scheme: 'secp256k1',
    schemes: ['secp256k1', 'slh-dsa-shake-128s'],
    signal: 'funding',
    maxNodes: 20,
  },
  eras: ['legacy-v3', 'pq-v4'],
  schemes: [
    'secp256k1',
    'bls-basic',
    'slh-dsa-shake-128s',
    ...(shrincsOwner ? ['shrincs-sha256'] : []),
  ],
  ...(shrincsOwner && hdRegistration && { nativeFunding: 'p2mr-address-v1' }),
  roles: ['owner', 'operator', 'collateral', 'voting'],
  keySelection: 'wallet-approval',
  result: 'operator-authorized-transaction',
  requiresFeeInputSignatures: true,
  feeSigning: 'same-origin-authorized-psbt-v1',
});
