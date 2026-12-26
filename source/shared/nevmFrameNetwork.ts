import { EVM_NETWORK_DEFINITIONS } from './evmNetworks.ts';
import { projectPaymentCommitment } from './p2mrPaymentCommitment.ts';
import { getPqFrameLaunchNetworkMode } from './syscoinNetworkPolicy.ts';

type Deployment = Readonly<{
  chainId: 57 | 5700;
  enabled: true;
  genesisHash: string;
  origin: string;
  relay: string;
  relayCodeHash: string;
  relayImplementationHash: string;
  vault: string;
  vaultCodeHash: string;
  vaultImplementationHash: string;
}>;

// Add an entry only after the chain, site and deployed bridge have been
// qualified together. A site, custom RPC or saved network cannot register one.
const deployments: readonly Deployment[] = [];
// Wallet Send and site calls share a factory. Each site still needs consent.
// Qualify the factory and account implementation on each chain first.
type WalletDeployment = Pick<Deployment, 'chainId' | 'enabled' | 'genesisHash'>;
const walletDeployments: readonly WalletDeployment[] = [];
export const hasNevmWalletNetwork = walletDeployments.some(
  (entry) => entry.enabled
);
// Both SDK generations expose a payment commitment. Only the SHRINCS
// generation reconstructs the 0xc4 receiver the Bridge will actually pay.
function supportsFramePayments() {
  if (!deployments.length) return false;
  const paymentCommitment = '42'.repeat(32);
  const address =
    'sys1zfn5d6qjqmf24sh5qcajwka5vgdq7j9q952yypd4f2r5mc6p5fp0q8l6vqx';
  try {
    return (
      projectPaymentCommitment(
        { isImported: true, xpub: address, address, paymentCommitment },
        { kind: 'syscoin', chainId: 57, slip44: 57 }
      ) === paymentCommitment
    );
  } catch {
    return false;
  }
}

const hasShrincsPayments = supportsFramePayments();
export const hasNevmFrameNetwork =
  deployments.length !== 0 && hasShrincsPayments;
export type NevmFrameNetwork = {
  chainId: number | string;
  kind?: string;
  rpcUrl?: string;
  slip44?: number;
  url?: string;
};

export function nevmWalletNetwork(network: NevmFrameNetwork) {
  if (
    !walletDeployments.length ||
    network?.slip44 !== 60 ||
    getPqFrameLaunchNetworkMode(network) !== 'nevm-frames'
  )
    return;
  const pins = walletDeployments.find(
    (entry) => entry.enabled && entry.chainId === Number(network.chainId)
  );
  if (!pins) return;
  const url = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === pins.chainId
  )?.network.url;
  if (url) return { pins, url };
}

export function nevmFrameNetwork(network: NevmFrameNetwork, origin: string) {
  if (
    !hasNevmFrameNetwork ||
    !network ||
    network.slip44 !== 60 ||
    getPqFrameLaunchNetworkMode(network) !== 'nevm-frames'
  )
    return;
  const pins = deployments.find(
    (entry) =>
      entry.enabled &&
      entry.chainId === Number(network.chainId) &&
      entry.origin === origin &&
      origin.startsWith('https://')
  );
  if (!pins) return;
  const url = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === pins.chainId
  )?.network.url;
  if (url) return { pins, url };
}

export function isRegisteredBridgeTarget(chainId: number, to: string) {
  const address = to.toLowerCase();
  return deployments.some(
    (entry) =>
      entry.chainId === chainId &&
      (entry.vault.toLowerCase() === address ||
        entry.relay.toLowerCase() === address)
  );
}
