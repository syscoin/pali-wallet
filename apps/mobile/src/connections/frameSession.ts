import type { DappGrant } from '../../../../source/shared/dappTypes.ts';
import { frameSiteNetwork, frameSiteOrigin } from '../../../../source/shared/frameSite.ts';
import { canReviewEvmDappRequest } from '../../../../source/shared/syscoinNetworkPolicy.ts';
import { createDappSigningApproval } from '../../../../source/wallet/dappSigningApproval.ts';
import { getDappOrigin } from '../../../../source/utils/dappOrigin.ts';
import { createNativePrivateAuthenticationScope } from '../custody/privateAuthentication.ts';
import type { NativeConnectionAccount, NativeConnectionHost, NativeRequestAuthenticationBinder } from './host.ts';
import { isFrameReceiverRoute, RECEIVER_METHODS } from './nevmFrames.ts';
import { findKnownNativeNetwork, type NativeNetworkRegistration } from '../custody/networkContext.ts';
import type { WalletConnectProposal, WalletConnectSession } from './walletConnect.ts';

type Context = ReturnType<NativeConnectionHost['context']>;
type Binding = NonNullable<DappGrant['frameAccount']>;
type Preview = { owner: string; accountId: string; networkId: string; generation: number; revision: number; frame: Binding };

export type FrameReceiver = Binding & Readonly<{
  networkId: string;
  chainId: number;
  methods: readonly string[];
}>;
export function receiverGrant(grant: DappGrant | undefined) {
  return (grant as (DappGrant & { frameReceiver?: FrameReceiver }) | undefined)?.frameReceiver;
}

type Permissions = { chains?: string[]; methods?: string[]; events?: string[] };
export function requestedScopes(proposal: WalletConnectProposal, chain: string, explicit = false) {
  return [proposal.requiredNamespaces, proposal.optionalNamespaces].flatMap(group =>
    Object.entries(group).flatMap(([name, raw]) => {
      if (!raw || typeof raw !== 'object' || (name !== chain && name !== chain.split(':')[0])) return [];
      const scope = raw as Permissions;
      if (scope.chains !== undefined) return Array.isArray(scope.chains) && scope.chains.includes(chain) ? [scope] : [];
      return !explicit || name === chain ? [scope] : [];
    }));
}

export function receiverOptions(host: NativeConnectionHost, proposal: WalletConnectProposal, account: NativeConnectionAccount) {
  const context = host.context(), origin = getDappOrigin(proposal.metadata.url);
  const site = host.nevmFrame;
  if (proposal.verification.validation !== 'VALID' || proposal.verification.isScam ||
      !origin || !site?.supportsMessages || !site.receiverNetworks || account.type !== 'HDAccount' ||
      context.network.kind !== 'ethereum' || account.id !== context.activeAccountId ||
      !context.unlocked) return [];
  const source = 'eip155:' + context.network.chainId;
  if (!requestedScopes(proposal, source).length || (!frameSiteNetwork(context.network) &&
      !canReviewEvmDappRequest('eth_sendTransaction', context.network, account.type))) return [];
  return site.receiverNetworks(origin).flatMap(network => {
    const profile = frameSiteNetwork(network);
    if (!profile || !findKnownNativeNetwork(network.id, network) ||
        !isFrameReceiverRoute(context.network.chainId, profile.chainId) ||
        !site.available(origin, 'eth_requestAccounts', network.id) ||
        !site.available(origin, 'eth_signTypedData_v4', network.id)) return [];
    const chain = 'eip155:' + profile.chainId;
    // An unqualified family without a chain list never opts another account in.
    const requested = requestedScopes(proposal, chain, true);
    const methods = [...new Set(requested.flatMap(scope => scope.methods ?? [])
      .filter(method => RECEIVER_METHODS.includes(method)))];
    if (!methods.includes('eth_signTypedData_v4')) return [];
    return [{ network, chain, methods }];
  });
}

export function receiverMatches(session: WalletConnectSession, receiver: FrameReceiver,
  sourceChainId: number, sender: string): boolean {
  const chain = 'eip155:' + receiver.chainId, source = 'eip155:' + sourceChainId;
  const scope = session.namespaces[chain], primary = session.namespaces.eip155;
  return Object.keys(session.namespaces).length === 2 &&
    !!primary && primary.accounts.length === 1 &&
    primary.accounts[0]?.toLowerCase() === source + ':' + sender.toLowerCase() &&
    (!primary.chains || (primary.chains.length === 1 && primary.chains[0] === source)) &&
    !primary.methods.includes('wallet_changeAccount') &&
    !!scope && scope.accounts.length === 1 &&
    scope.accounts[0]?.toLowerCase() === chain + ':' + receiver.sender.toLowerCase() &&
    (!scope.chains || (scope.chains.length === 1 && scope.chains[0] === chain)) &&
    scope.methods.length === receiver.methods.length &&
    receiver.methods.every(method => scope.methods.includes(method));
}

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
  private readonly previews = new WeakMap<WalletConnectProposal, Map<string, Preview>>();

  get(proposal: WalletConnectProposal, context: Context, account: NativeConnectionAccount,
    generation: number, revision: number, receiver?: NativeNetworkRegistration): Binding | null | undefined {
    const profile = frameSiteNetwork(receiver ?? context.network);
    if (account.type !== 'HDAccount' || !profile) return undefined;
    const preview = this.previews.get(proposal)?.get(receiver?.id ?? context.networkId);
    return preview && preview.owner === account.address && preview.generation === generation &&
      preview.revision === revision && preview.networkId === context.networkId &&
      preview.frame.genesis === profile.genesis && preview.accountId === account.id &&
      context.activeAccountId === account.id ? preview.frame : null;
  }

  async prepare(host: NativeConnectionHost, proposal: WalletConnectProposal, account: NativeConnectionAccount,
    revision: number, signal: AbortSignal, bind: NativeRequestAuthenticationBinder,
    subscribe: (check: () => void) => () => void, guard: () => void, receiver?: NativeNetworkRegistration) {
    const context = host.context();
    const profile = frameSiteNetwork(receiver ?? context.network);
    const origin = getDappOrigin(proposal.metadata.url);
    const site = host.nevmFrame;
    const generation = host.sessionGeneration();
    if (!site || !profile || !origin || account.type !== 'HDAccount' ||
        proposal.verification.validation !== 'VALID' || proposal.verification.isScam ||
        !site.available(origin, 'eth_requestAccounts', receiver?.id)) throw Error('Frame account unavailable');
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
          site !== host.nevmFrame || !site.available(origin, 'eth_requestAccounts', receiver?.id)) throw Error('Frame connection changed');
    };
    try {
      check();
      const prepared = await site.prepare({
        origin, accountId: account.id, networkId: context.networkId, receiverNetworkId: receiver?.id,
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
        const entries = this.previews.get(proposal) ?? new Map<string, Preview>();
        this.previews.set(proposal, entries);
        entries.set(receiver?.id ?? context.networkId, { owner: account.address, accountId: account.id, generation, revision,
          networkId: context.networkId, frame: Object.freeze({ owner: account.address, sender, genesis: profile.genesis }) });
      } finally { prepared.close(); }
    } finally {
      scope.retire();
      approval.dispose();
    }
  }
}
