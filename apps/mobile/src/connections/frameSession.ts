import type { DappGrant } from '../../../../source/shared/dappTypes.ts';
import { frameSiteNetwork, frameSiteOrigin } from '../../../../source/shared/frameSite.ts';
import { createDappSigningApproval } from '../../../../source/wallet/dappSigningApproval.ts';
import { getDappOrigin } from '../../../../source/utils/dappOrigin.ts';
import { createNativePrivateAuthenticationScope } from '../custody/privateAuthentication.ts';
import type { NativeConnectionAccount, NativeConnectionHost, NativeRequestAuthenticationBinder } from './host.ts';
import type { WalletConnectProposal } from './walletConnect.ts';

type Context = ReturnType<NativeConnectionHost['context']>;
type Binding = NonNullable<DappGrant['frameAccount']>;
type Preview = { owner: string; accountId: string; networkId: string; generation: number; revision: number; frame: Binding };

export function frameSessionAddress(account: NativeConnectionAccount, network: Context['network'], grant: DappGrant) {
  const target = frameSiteNetwork(network);
  if (!target || grant.accountType !== 'HDAccount') return grant.frameAccount ? null : account;
  const bound = grant.frameAccount;
  if (!bound || !frameSiteOrigin(network, grant.host) || grant.chainId !== target.chainId ||
      bound.genesis !== target.genesis || bound.owner !== account.address) return null;
  return { ...account, address: bound.sender, xpub: '' };
}

/** Preparing a namespace authenticates the owner locally. No session, grant
 * or address leaves the wallet until a second action on the displayed sender. */
export class FrameProposals {
  private readonly previews = new WeakMap<WalletConnectProposal, Preview>();

  get(proposal: WalletConnectProposal, context: Context, account: NativeConnectionAccount,
    generation: number, revision: number): Binding | null | undefined {
    const profile = frameSiteNetwork(context.network);
    if (account.type !== 'HDAccount' || !profile) return undefined;
    const preview = this.previews.get(proposal);
    return preview && preview.owner === account.address && preview.generation === generation &&
      preview.revision === revision && preview.networkId === context.networkId &&
      preview.frame.genesis === profile.genesis && preview.accountId === account.id &&
      context.activeAccountId === account.id ? preview.frame : null;
  }

  async prepare(host: NativeConnectionHost, proposal: WalletConnectProposal, account: NativeConnectionAccount,
    revision: number, signal: AbortSignal, bind: NativeRequestAuthenticationBinder,
    subscribe: (check: () => void) => () => void, guard: () => void) {
    const context = host.context();
    const profile = frameSiteNetwork(context.network);
    const origin = getDappOrigin(proposal.metadata.url);
    const site = host.nevmFrame;
    const generation = host.sessionGeneration();
    if (!site || !profile || !origin || account.type !== 'HDAccount' ||
        proposal.verification.validation !== 'VALID' || proposal.verification.isScam ||
        !site.available(origin, 'eth_requestAccounts')) throw Error('Frame account unavailable');
    // This identity is confined to the local preview. It never enters the
    // permission store and cannot be used for a transaction.
    const pending: DappGrant = { accountId: account.index, accountType: account.type as DappGrant['accountType'],
      chain: context.network.kind, chainId: context.network.chainId, date: Date.now(), host: origin };
    const approval = createDappSigningApproval({
      signal, subscribe, readScope() {
        const live = host.context();
        const selected = live.accounts.find(candidate => candidate.id === live.activeAccountId);
        return {
          grant: pending, network: live.network, sessionGeneration: host.sessionGeneration(),
          isBitcoinBased: live.network.kind !== 'ethereum',
          account: { id: selected?.index ?? -1, type: selected?.type ?? '', address: selected?.address, xpub: selected?.xpub },
        };
      },
    });
    const scope = createNativePrivateAuthenticationScope();
    const check = () => {
      guard();
      approval.assertCurrent();
      const live = host.context();
      if (!live.unlocked || live.activeAccountId !== account.id || live.networkId !== context.networkId ||
          site !== host.nevmFrame || !site.available(origin, 'eth_requestAccounts')) throw Error('Frame connection changed');
    };
    try {
      check();
      const prepared = await site.prepare({
        origin, accountId: account.id, networkId: context.networkId,
        approval, authentication: bind(scope, check), checkDocument: async () => check(),
        onBroadcast: () => { throw Error('Cannot submit while connecting'); },
        request: { method: 'eth_requestAccounts', params: [] },
      });
      try {
        check();
        const sender = await prepared.confirm();
        check();
        if (typeof sender !== 'string' || !/^0x[0-9a-f]{40}$/i.test(sender) ||
            sender.toLowerCase() === account.address.toLowerCase() || /^0x0{40}$/i.test(sender))
          throw Error('Invalid Frame sender');
        this.previews.set(proposal, { owner: account.address, accountId: account.id, generation, revision,
          networkId: context.networkId, frame: Object.freeze({ owner: account.address, sender, genesis: profile.genesis }) });
      } finally { prepared.close(); }
    } finally {
      scope.retire();
      approval.dispose();
    }
  }
}
