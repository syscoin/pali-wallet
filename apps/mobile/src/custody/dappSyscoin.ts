import { projectPaymentCommitment } from '../../../../source/shared/p2mrPaymentCommitment.ts';
import { UTXO_ACTIVITY_LIMITS } from '../core/utxoActivity.ts';
import type { DappSyscoinReadRequest } from '../../../../source/shared/dappSyscoinReads.ts';
import { projectDappSyscoinTransactions } from '../../../../source/shared/dappSyscoinReads.ts';
import { sentryDappCapabilities } from '../../../../source/shared/sentryDappCapabilities.ts';
import { canonicalSentryNetwork, SENTRY_NETWORKS } from '../../../../source/shared/sentryNetworks.ts';
import { createBlockbookAccountHistory, readHistoryCount } from '../../../../source/shared/blockbookAccountHistory.ts';
import { assertPublicResponseBudget } from '../../../../source/utils/requestPayloadBudget.ts';
import type { NativeConnectionAccount } from '../connections/host.ts';
import { findUtxoNetwork, getUtxoSdkNetwork, resolveUtxoNetwork, type UtxoNetwork } from '../core/utxoNetworks.ts';
import { parseUtxoPublicIdentifier } from '../core/utxoIdentifier.ts';
import { normalizeUtxoAddress } from '../core/utxoAddresses.ts';
import { createOwnedUtxoBlockbookRead } from '../../../../source/wallet/utxoBlockbookReads.ts';
import { exactUtxoResponseFetch, openUtxoReadSession, readNativeP2MRPaymentActive } from '../core/utxoReadSession.ts';
import type { NativeCustodyAuthority } from './authority.ts';

export type NativeConnectionUtxoHost = Readonly<{
  registration(): UtxoNetwork;
  anchor(xpub: string): string;
  assertPaymentPublication?(address: string, signal: AbortSignal, assertCurrent: () => void): Promise<void>;
  read(request: DappSyscoinReadRequest, owner: NativeConnectionAccount, signal: AbortSignal, assertCurrent: () => void): Promise<unknown>;
}>;
export type NativeConnectionUtxoPublicMethod = 'getChangeAddress' | 'getCurrentAddressPubkey' | 'getBip32Path';
export type NativeConnectionUtxoPublicRead = (method: NativeConnectionUtxoPublicMethod, owner: Readonly<{ accountId: string; xpub: string }>, isChangeAddress: boolean, signal: AbortSignal, assertCurrent: () => void) => Promise<string>;

/** Public reads retain the saved full-genesis registration and the granted stable account key. */
export function createNativeDappSyscoinHost(ports: Readonly<{
  source: Pick<NativeCustodyAuthority, 'getSnapshot' | 'getCatalogue'>;
  readPublic: NativeConnectionUtxoPublicRead;
  fetch(url: string, init: RequestInit): Promise<Response>;
}>): NativeConnectionUtxoHost {
  const registration = () => {
    const state = ports.source.getSnapshot(), catalogue = ports.source.getCatalogue();
    const network = catalogue && findUtxoNetwork(catalogue.active.networkId, catalogue.utxoNetworks);
    if (state.phase !== 'ready' || !network || state.account?.network !== network.id) throw new Error('CONTEXT_CHANGED');
    return resolveUtxoNetwork(network);
  };
  const history = createBlockbookAccountHistory(async () => { throw new Error('An owned history read is required'); });
  return Object.freeze({ registration, anchor: xpub => parseUtxoPublicIdentifier(xpub, registration()).address,
    async assertPaymentPublication(address, signal, assertCurrent) {
      const network = registration(), captured = JSON.stringify(network);
      const check = () => { assertCurrent(); if (signal.aborted || JSON.stringify(registration()) !== captured) throw new Error('CONTEXT_CHANGED'); };
      if (!(await readNativeP2MRPaymentActive(network, address, signal, check, ports.fetch))) throw new Error('Payment preparation is inactive');
      check();
    },
    async read(request, owner, signal, assertCurrent) {
      const network = registration(), captured = JSON.stringify(network);
      const check = () => { assertCurrent(); if (signal.aborted || JSON.stringify(registration()) !== captured) throw new Error('CONTEXT_CHANGED'); };
      check();
      const account = parseUtxoPublicIdentifier(owner.xpub, network);
      if (account.identifier !== owner.xpub) throw new Error('CONTEXT_CHANGED');
      switch (request.method) {
        case 'sys_requestAccounts': return [owner.address];
        case 'wallet_getAccount':
        case 'sys_getAccount': {
          const window = owner.xpub.startsWith('p2mrw1:');
          const canFund = window && owner.type === 'HDAccount' && owner.hasPublicPaymentSigner &&
            account.address === owner.address;
          const paymentCommitment = projectPaymentCommitment({ ...owner, isImported: owner.type === 'Imported' },
            { ...network, kind: 'syscoin' }, !!canFund);
          return {
            id: owner.index, label: owner.label, address: owner.address,
            ...(!window && { xpub: owner.xpub }), ...(paymentCommitment && { paymentCommitment }),
            ...(canFund && { paymentFundingAddress: owner.address }),
            ...((canFund || paymentCommitment) && { paymentSignatureSuite: 'shrincs-sha256-v1' }),
          };
        }
        case 'sys_isConnected': return true;
        case 'sys_getNetwork': return { ...getUtxoSdkNetwork(network), genesisHash: network.genesisHash };
        case 'sys_getPublicKey': return owner.xpub.startsWith('p2mrw1:') ? null : owner.xpub;
        case 'sys_isValidSYSAddress': try { normalizeUtxoAddress(request.params[0] as string, network); return true; } catch { return false; }
        case 'sys_getSentryCapabilities':
          {
            const selected = canonicalSentryNetwork(network.chainId);
            if (!selected || SENTRY_NETWORKS[selected].genesisHash !== network.genesisHash)
              throw new Error('Sentry is unavailable on this network');
            const exact = exactUtxoResponseFetch(ports.fetch);
            const reader = createOwnedUtxoBlockbookRead({kind: 'status', url: network.endpoint}, signal, check,
              (url, init) => { if (typeof url !== 'string' || !init) throw new Error('Invalid status request'); return exact(url, init); });
            const active = await reader.getShrincsOwnerAndPaymentActive(network.chainId).catch(() => false);
            check();
            return sentryDappCapabilities(active, owner.xpub.startsWith('p2mrw1:'));
          }
        case 'sys_getChangeAddress': case 'sys_getCurrentAddressPubkey': case 'sys_getBip32Path': {
          const method = request.method.slice(4) as NativeConnectionUtxoPublicMethod;
          const result = await ports.readPublic(method, { accountId: owner.id, xpub: owner.xpub }, !!(request.params[0] as { isChangeAddress?: boolean } | undefined)?.isChangeAddress, signal, check);
          check(); return result;
        }
        case 'sys_getTransactions': case 'sys_transaction': {
          const historyIdentifier = owner.xpub.startsWith('p2mrw1:') ? owner.address : owner.xpub;
          const historyKind = historyIdentifier === owner.address ? 'address' : account.kind === 'account' ? 'xpub' : 'address';
          const session = await openUtxoReadSession(network, { fetch: ports.fetch, timeoutMs: UTXO_ACTIVITY_LIMITS.timeoutMs }, signal, true, UTXO_ACTIVITY_LIMITS.bytes * (UTXO_ACTIVITY_LIMITS.windowPages + 2), UTXO_ACTIVITY_LIMITS.bytes, check);
          try {
            const rows = new Map<string, Record<string, unknown>>();
            // Same public activity window as native Activity: five pages of twenty rows.
            for (let page = 1; page <= UTXO_ACTIVITY_LIMITS.windowPages; page++) {
              const data = await history.fetchAccountHistory(network.endpoint, historyIdentifier, history.getHistoryRequestOptions(network.endpoint, historyIdentifier, page, UTXO_ACTIVITY_LIMITS.pageSize), page > 1, {
                assertCurrent: check,
                fetch: async (url, identifier, query) => {
                  check(); if (url !== network.endpoint || identifier !== historyIdentifier) throw new Error('CONTEXT_CHANGED');
                  const result = await session.read(`/api/v2/${historyKind}/${encodeURIComponent(identifier)}?${query}`, true);
                  check(); assertPublicResponseBudget(result);
                  const transactions = (result as { transactions?: unknown }).transactions;
                  if (transactions !== undefined && (!Array.isArray(transactions) || transactions.length > UTXO_ACTIVITY_LIMITS.pageSize)) throw new Error('Invalid history page');
                  return result;
                },
              });
              check();
              for (const row of data.transactions) rows.set(row.txid, row);
              const totalPages = readHistoryCount(data.totalPages);
              if (!data.transactions.length || totalPages !== null && page >= totalPages) break;
            }
            await session.verifyAnchor(); check();
            const result = projectDappSyscoinTransactions([...rows.values()]); assertPublicResponseBudget(result);
            return request.method === 'sys_transaction' ? result.find(row => row.txid === request.params[0]) ?? null : result;
          } finally { session.close(); }
        }
      }
    },
  });
}
