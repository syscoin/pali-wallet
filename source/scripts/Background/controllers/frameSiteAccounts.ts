import { frameSiteNetwork, frameSiteOrigin } from '../../../shared/frameSite';

import type { DappGrant, DappPublicAccount } from '../../../shared/dappTypes';
import type { NevmFrameNetwork } from '../../../shared/nevmFrameNetwork';

type Projection = {
  generation: number;
  owner: string;
  sender: string;
  xpub: string;
};

// A grant can span EVM networks. Disclosure of a derived address is specific
// to the chain, the current wallet and this exact instance of the grant.
const publicSenders = new WeakMap<DappGrant, Map<string, Projection>>();

function projectionKey(network: NevmFrameNetwork, grant: DappGrant) {
  if (grant.accountType !== 'HDAccount' || grant.chain !== 'ethereum') return;
  const profile = frameSiteNetwork(network);
  if (profile) return profile.chainId + '/' + profile.genesis;
}

export function approveFrameAddress(
  grant: DappGrant,
  network: NevmFrameNetwork,
  account: DappPublicAccount,
  generation: number,
  sender: string
) {
  const key = projectionKey(network, grant);
  if (
    !key ||
    !frameSiteOrigin(network, grant.host) ||
    !/^0x[0-9a-f]{40}$/i.test(sender) ||
    /^0x0{40}$/i.test(sender) ||
    account.address.toLowerCase() === sender.toLowerCase()
  )
    throw Error('Frame account unavailable.');
  const addresses = publicSenders.get(grant) ?? new Map<string, Projection>();
  addresses.set(key, {
    generation,
    owner: account.address,
    xpub: account.xpub,
    sender,
  });
  publicSenders.set(grant, addresses);
}

export function projectFrameAccount<T extends DappPublicAccount>(
  account: T,
  grant: DappGrant,
  network: NevmFrameNetwork,
  generation: number
): T | null {
  const key = projectionKey(network, grant);
  if (!key) return account;
  const approved = publicSenders.get(grant)?.get(key);
  if (
    !approved ||
    approved.generation !== generation ||
    approved.owner !== account.address ||
    approved.xpub !== account.xpub ||
    !frameSiteOrigin(network, grant.host)
  )
    return null;
  return { ...account, address: approved.sender, xpub: '', balances: {} };
}
