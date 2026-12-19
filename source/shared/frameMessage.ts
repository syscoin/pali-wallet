import { EVM_NETWORK_DEFINITIONS } from './evmNetworks.ts';
import { guardianNetworkConfig } from './guardianNetworkConfig.ts';
import {
  isNevmFrameMethod,
  nevmWalletNetwork,
  type NevmFrameNetwork,
} from './nevmFrameNetwork.ts';
import { getPqFrameLaunchNetworkMode } from './syscoinNetworkPolicy.ts';

export const frameMessageMethod = 'pali_signFrameMessage' as const;
export const isFrameDappMethod = (
  method: string
): method is
  | typeof frameMessageMethod
  | 'pali_getFrameAccount'
  | 'pali_sendFrameTransaction' =>
  method === frameMessageMethod || isNevmFrameMethod(method);

export type FrameMessage = Readonly<
  {
    chainId: 57 | 5700 | 5757;
    challenge: string;
    expiresAt: number;
  } & ({ purpose: 'receive' } | { message: string; purpose: 'message' })
>;

// A site can ask for a different receiving chain, but it cannot choose the
// wallet's RPC, account derivation or genesis. Only Wallet Send profiles qualify.
export function frameMessageTarget(chainId: number) {
  if (chainId === 5757) {
    const config = guardianNetworkConfig();
    if (config) return { chainId, ...config } as const;
  }
  if (chainId === 57 || chainId === 5700) {
    const registered = EVM_NETWORK_DEFINITIONS.find(
      (entry) => entry.network.chainId === chainId
    );
    const config = registered && nevmWalletNetwork(registered.network);
    if (config?.pins.chainId === chainId)
      return {
        chainId,
        genesis: config.pins.genesisHash,
        url: config.url,
        pins: config.pins,
      } as const;
  }
}

function hasMainnetTarget() {
  return !!(frameMessageTarget(5757) || frameMessageTarget(57));
}

export function hasFrameMessages() {
  return hasMainnetTarget() || !!frameMessageTarget(5700);
}

export function allowsFrameMessages(network: NevmFrameNetwork, origin: string) {
  try {
    return (
      !!network &&
      network.slip44 === 60 &&
      getPqFrameLaunchNetworkMode(network) !== 'unsupported' &&
      origin.startsWith('https://') &&
      new URL(origin).origin === origin &&
      (Number(network.chainId) === 5700
        ? !!frameMessageTarget(5700)
        : [1, 57, 5757].includes(Number(network.chainId)) && hasMainnetTarget())
    );
  } catch {
    return false;
  }
}

export function readFrameMessageParams(
  params: readonly unknown[],
  sourceChainId: number
): FrameMessage {
  const input: unknown =
    Array.isArray(params) && params.length === 1 ? params[0] : null;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw Error('Invalid Frame message.');
  const now = Math.floor(Date.now() / 1000);
  const { chainId, purpose, challenge, expiresAt, message } = input as Record<
    string,
    unknown
  >;
  const keys = Object.keys(input);
  if (
    !['chainId', 'purpose', 'challenge', 'expiresAt'].every((key) =>
      keys.includes(key)
    ) ||
    (chainId !== 57 && chainId !== 5757 && chainId !== 5700) ||
    // Testnet cannot ask for a mainnet identity or vice versa.
    (chainId === 5700) !== (sourceChainId === 5700) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + 300 ||
    typeof challenge !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(challenge) ||
    /^0x0+$/.test(challenge)
  )
    throw Error('Invalid or expired Frame message.');
  if (purpose === 'receive' && keys.length === 4)
    return Object.freeze({ chainId, challenge, expiresAt, purpose });
  // The receiver challenge has fixed semantics. Ordinary messages must be
  // displayed in full on the currently selected network, never as a digest.
  if (
    purpose === 'message' &&
    chainId === sourceChainId &&
    keys.length === 5 &&
    keys.includes('message') &&
    typeof message === 'string' &&
    /^[ -~]{1,1024}$/.test(message) &&
    message.trim() === message
  )
    return Object.freeze({ chainId, challenge, expiresAt, purpose, message });
  throw Error('Invalid Frame message.');
}

export function parseFrameMessage(
  params: readonly unknown[],
  network: NevmFrameNetwork,
  origin: string
): FrameMessage {
  if (!allowsFrameMessages(network, origin))
    throw Error('Frame message signing is unavailable.');
  const input = readFrameMessageParams(params, Number(network.chainId));
  if (!frameMessageTarget(input.chainId))
    throw Error('Unregistered Frame network.');
  return input;
}
