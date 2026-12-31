import { ZeroAddress, ZeroHash, getAddress, id, isHexString } from 'ethers';

import { frameSiteNetwork } from '../shared/frameSite.ts';

import { pairPrivateGuardianFrameRpc } from './eip8141PrivateRpc.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { frameNetworkTransport } from './guardianNetwork.ts';
import { pairNevmSiteRpc } from './nevmFrame.mjs';
import { quantity, word } from './nevmFrameProfile.mjs';
import type { NevmFrameNetwork } from '../shared/nevmFrameNetwork.ts';

const maxUint64 = (BigInt(1) << BigInt(64)) - BigInt(1);

// The host supplies only its already-authorized Frame projection. Empty code
// at nonce zero is valid for a first send. The signer still derives the exact
// CREATE2 address and checks the current owner before authorizing any calls.
export async function frameBatchEligible(
  network: NevmFrameNetwork | undefined,
  sender: string,
  fetcher?: Parameters<typeof frameNetworkTransport>[2]
): Promise<boolean> {
  try {
    const target = frameSiteNetwork(network);
    if (!target || !isHexString(sender, 20) || sender === ZeroAddress)
      return false;
    const address = getAddress(sender);
    const { request } = frameNetworkTransport(
      target.genesis,
      target.url,
      fetcher
    );
    if (target.chainId === 5757) {
      const client = pairPrivateGuardianFrameRpc(request, {
        ...guardianDeployment,
        expectedGenesisHash: target.genesis,
      });
      // Read the freeze flags even when no recovery module is installed.
      const state = await client.readAccount(
        address,
        undefined,
        false,
        undefined,
        undefined,
        true
      );
      return (
        state.blockHash !== ZeroHash &&
        state.validator === ZeroAddress &&
        state.guardian.recovery === ZeroAddress &&
        state.guardian.approvalCommitment === ZeroHash &&
        !state.guardian.frozen &&
        !state.guardian.requireSpendingKey &&
        (!state.deployed ||
          (state.commitment !== ZeroHash &&
            state.rotation < maxUint64 &&
            state.nonce > BigInt(0) &&
            state.nonce < maxUint64))
      );
    }

    // The existing NEVM owner reader verifies factory, implementation, proxy,
    // nonce and owner policy at a supplied canonical hash. Capabilities concern
    // the current policy, so use the tip even before it reaches finality.
    const client = await pairNevmSiteRpc(request, target.pins);
    const header = (await request('eth_getBlockByNumber', [
      'latest',
      false,
    ])) as {
      hash: string;
      number: string;
    };
    const blockHash = word(header.hash);
    if (blockHash === ZeroHash || quantity(header.number) > maxUint64)
      return false;
    const state = await client.finalizedOwner(address, blockHash);
    if (state.deployed) {
      const flags = await Promise.all(
        ['frozen()', 'requiresSpendingKey()'].map(async (signature) =>
          word(
            await request('eth_call', [
              { to: address, data: id(signature).slice(0, 10) },
              { blockHash, requireCanonical: true },
            ])
          )
        )
      );
      if (flags.some((flag) => flag !== ZeroHash)) return false;
    }
    const end = (await request('eth_getBlockByNumber', [
      header.number,
      false,
    ])) as typeof header;
    return end.number === header.number && word(end.hash) === blockHash;
  } catch {
    // A capability probe must fail closed without disclosing account policy.
    return false;
  }
}
