import {
  allowsFrameMessages,
  frameMessageMethod,
  hasFrameMessages,
  isFrameDappMethod,
} from '../../../shared/frameMessage';
import {
  hasNevmFrameNetwork,
  nevmFrameNetwork,
} from '../../../shared/nevmFrameNetwork';
import {
  createDappSigningApproval,
  dappSigningApprovalExpired,
} from '../../../wallet/dappSigningApproval';
import { isLegacyEvmWalletKey } from '../../../wallet/legacyEvmWalletKey';
import { guardianWallets } from '../controllers/guardianWallet';
import { getController } from 'scripts/Background';
import store from 'state/store';
import { matchAttestedDappOrigin } from 'utils/dappOrigin';

import type { TransactionApprovalDocument } from './approvalSubmission';
import type { IEnhancedRequestContext } from '../controllers/message-handler/types';

// Classic extension workers need to discover their packaged chunks at startup.
const signer =
  (hasNevmFrameNetwork || hasFrameMessages()) &&
  import(
    /* webpackChunkName: "guardian-hd" */ '../controllers/nevmFrame'
  ).catch(() => undefined);

export function captureFrameApproval({
  host,
  method,
  sender,
  signal,
  params = [],
}: IEnhancedRequestContext['originalRequest']) {
  const { wallet } = getController();
  const access = guardianWallets.get(wallet);
  const { vault } = store.getState();
  const { id, type } = vault.activeAccount;
  const account = vault.accounts[type]?.[id];
  if (
    !access ||
    sender.tab?.id === undefined ||
    !sender.documentId ||
    matchAttestedDappOrigin(sender.url, sender.origin) !== host ||
    !isFrameDappMethod(method) ||
    !(method === frameMessageMethod
      ? allowsFrameMessages(vault.activeNetwork, host)
      : nevmFrameNetwork(vault.activeNetwork, host)) ||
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
        ReturnType<typeof import('../controllers/nevmFrame').prepareFrame>
      >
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
          session = await api.prepareFrame({
            method,
            origin: host,
            params,
            phrase,
            index: id,
            address: account.address,
            network: vault.activeNetwork,
            current,
            checkDocument,
            onBroadcast,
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
