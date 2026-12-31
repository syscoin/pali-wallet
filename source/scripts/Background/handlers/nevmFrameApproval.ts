import {
  frameSiteOrigin,
  hasFrameSiteNetworks,
  isSiteConnection,
  isSiteRequest,
} from '../../../shared/frameSite';
import { isFrameWeb3Message } from '../../../shared/frameWeb3';
import {
  createDappSigningApproval,
  dappSigningApprovalExpired,
} from '../../../wallet/dappSigningApproval';
import { isLegacyEvmWalletKey } from '../../../wallet/legacyEvmWalletKey';
import { approveFrameAddress } from '../controllers/frameSiteAccounts';
import { guardianWallets } from '../controllers/guardianWallet';
import { clearProviderCache } from '../controllers/message-handler/provider-cache';
import { getController } from 'scripts/Background';
import store from 'state/store';
import { matchAttestedDappOrigin } from 'utils/dappOrigin';

import type { TransactionApprovalDocument } from './approvalSubmission';
import type { IEnhancedRequestContext } from '../controllers/message-handler/types';

// Classic extension workers need to discover their packaged chunks at startup.
const signer =
  hasFrameSiteNetworks &&
  import(
    /* webpackChunkName: "guardian-hd" */ '../controllers/nevmFrame'
  ).catch(() => undefined);

export async function canSendFrameBatch(
  network: Parameters<
    typeof import('../controllers/nevmFrame').frameBatchEligible
  >[0],
  sender: string
) {
  const api = await signer;
  if (!api) return false;
  try {
    return (await api.frameBatchEligible(network, sender)) === true;
  } catch {
    return false;
  }
}

export async function readFrameBatchStatus(
  options: Parameters<
    typeof import('../controllers/nevmFrame').readBatchStatus
  >[0]
) {
  const api = await signer;
  if (!api) throw Error('Frame history unavailable.');
  return api.readBatchStatus(options);
}

export function captureFrameApproval({
  host,
  method,
  sender,
  signal,
  params = [],
}: IEnhancedRequestContext['originalRequest']) {
  const { wallet, dapp } = getController();
  const site = isSiteRequest(method);
  const web3 = isFrameWeb3Message(method);
  const needsSender =
    method === 'eth_sendTransaction' || method === 'wallet_sendCalls' || web3;
  const projected = needsSender ? dapp.getAccount(host)?.address : undefined;
  const access = guardianWallets.get(wallet);
  const { vault } = store.getState();
  const { id, type } = vault.activeAccount;
  const account = vault.accounts[type]?.[id];
  if (
    !access ||
    sender.tab?.id === undefined ||
    !sender.documentId ||
    matchAttestedDappOrigin(sender.url, sender.origin) !== host ||
    (needsSender && !projected) ||
    (!site && !web3) ||
    !frameSiteOrigin(vault.activeNetwork, host) ||
    type !== 'HDAccount' ||
    !isLegacyEvmWalletKey(type, account) ||
    account.id !== id
  )
    throw dappSigningApprovalExpired();
  const { keyring, assertCurrent } = access.capture();
  const lifetime = createDappSigningApproval({
    signal,
    subscribe: (callback) => store.subscribe(callback),
    readScope() {
      const state = store.getState();
      const { vault: live } = state;
      const active = live.activeAccount;
      const selected = live.accounts[active.type]?.[active.id];
      return {
        account: {
          ...active,
          address: selected?.address,
          xpub: selected?.xpub,
        },
        network: live.activeNetwork,
        grant: state.dapp.dapps[host],
        isBitcoinBased: live.isBitcoinBased,
        sessionGeneration: wallet.getWalletSessionGeneration(),
      };
    },
  });
  try {
    lifetime.bindSigner('nevm-frame', () => {
      const state = store.getState();
      const selected = state.vault.accounts.HDAccount?.[id];
      return (
        getController().wallet === wallet &&
        keyring.isUnlocked() &&
        state.vaultGlobal.activeSlip44 === 60 &&
        selected?.id === id &&
        isLegacyEvmWalletKey(type, selected)
      );
    });
  } catch (error) {
    lifetime.dispose();
    throw error;
  }
  let session:
    | Awaited<
        ReturnType<typeof import('../controllers/nevmFrame').prepareMessage>
      >
    | Awaited<ReturnType<typeof import('../controllers/nevmFrame').prepareSite>>
    | undefined;
  let busy = false,
    retired = false;
  return {
    signal: lifetime.signal,
    dispose() {
      retired = true;
      session?.close();
      lifetime.dispose();
    },
    async command(
      input: unknown,
      document: TransactionApprovalDocument,
      onBroadcast: (hash: string) => void
    ) {
      if (busy || retired) throw dappSigningApprovalExpired();
      busy = true;
      const attempt = document.getSignal();
      function current() {
        if (retired || attempt.aborted) throw dappSigningApprovalExpired();
        document.assertCurrent();
        lifetime.assertCurrent();
        assertCurrent();
      }
      async function checkDocument() {
        current();
        await document.checkDocument();
        current();
      }
      try {
        await checkDocument();
        const command = input as { kind?: string; password?: string };
        if (
          command?.kind === 'unlock' &&
          typeof command.password === 'string' &&
          command.password &&
          Object.keys(command).length === 2 &&
          !session
        ) {
          const api = await signer;
          current();
          if (!api) throw Error();
          const phrase = await access.getSeed(command.password);
          current();
          if (!keyring.isSeedValid(phrase)) throw Error();
          const request = {
            origin: host,
            phrase,
            index: id,
            address: account.address,
            network: vault.activeNetwork,
            current,
            checkDocument,
          };
          session = site
            ? await api.prepareSite(
                access,
                request,
                projected
                  ? {
                      params,
                      sender: projected,
                      onBroadcast,
                      ...(method === 'wallet_sendCalls' && { method }),
                    }
                  : undefined
              )
            : await api.prepareMessage({
                ...request,
                sender: projected!,
                method,
                params,
              });
          await checkDocument();
          return { view: session.view };
        }
        if (
          command?.kind !== 'approve' ||
          Object.keys(command).length !== 1 ||
          !session
        )
          throw dappSigningApprovalExpired();
        const value = await session.confirm();
        await checkDocument();
        if (isSiteConnection(method)) {
          const grant = store.getState().dapp.dapps[host];
          if (typeof value !== 'string' || grant?.host !== host)
            throw dappSigningApprovalExpired();
          approveFrameAddress(
            grant,
            vault.activeNetwork,
            account,
            wallet.getWalletStateGeneration(),
            value
          );
          clearProviderCache();
          if (dapp.getAccount(host)?.address !== value)
            throw dappSigningApprovalExpired();
          await dapp.publishAccount(host);
          await checkDocument();
        }
        retired = true;
        return { value };
      } catch (error) {
        retired = true;
        session?.close();
        throw error;
      } finally {
        busy = false;
      }
    },
  };
}
