// Syscoin Core uses this consensus denomination on mainnet and Tanenbaum.
const SENTRY_COLLATERAL_SATOSHIS = '10000000000000';

export const SENTRY_NETWORKS = {
  regtest: {
    chainId: 31337,
    collateralSatoshis: '10000000000',
    genesisHash:
      '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194',
    defaultServiceUrl: '',
    encoding: { bech32Hrp: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4 },
  },
  mainnet: {
    chainId: 57,
    collateralSatoshis: SENTRY_COLLATERAL_SATOSHIS,
    genesisHash:
      '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab',
    defaultServiceUrl: 'https://sysnode.info',
    encoding: { bech32Hrp: 'sys', pubKeyHash: 0x3f, scriptHash: 0x05 },
  },
  testnet: {
    chainId: 5700,
    collateralSatoshis: SENTRY_COLLATERAL_SATOSHIS,
    genesisHash:
      '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222',
    defaultServiceUrl: '',
    encoding: { bech32Hrp: 'tsys', pubKeyHash: 0x41, scriptHash: 0xc4 },
  },
} as const;

export const canonicalSentryNetwork = (chainId: number) =>
  chainId === SENTRY_NETWORKS.mainnet.chainId
    ? 'mainnet'
    : chainId === SENTRY_NETWORKS.testnet.chainId
    ? 'testnet'
    : undefined;

export type SentryNetwork = keyof typeof SENTRY_NETWORKS;

export const validateSentryFeeLimit = (value: string): string => {
  if (!/^[1-9]\d{0,7}$/.test(value) || Number(value) > 10000000)
    throw new Error('Maximum fee must be between 1 and 10000000 satoshis');
  return value;
};

/** Only trusted wallet settings may choose a service origin. */
export const normalizeSentryServiceUrl = (value: string): string => {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new Error('Use an HTTPS service origin or a local loopback origin');
  return url.origin;
};
