import { publishedP2MRAddress } from '../../../shared/p2mrPublication';
import {
  createDappSessions,
  type DappSessionEvent,
} from '../../../wallet/dappSessions';
import { providerEventName } from '../../ContentScript/providerChannel';
import { notificationManager } from '../notification-manager';
import store, { dappPermissionPort } from 'state/store';
import type { IDAppController } from 'types/controllers';
import { removeSensitiveDataFromVault, removeXprv } from 'utils/account';
import { isAccountCompatibleWithNetwork } from 'utils/accountCompatibility';
import { getDappOrigin, matchAttestedDappOrigin } from 'utils/dappOrigin';
import { canPublishAccountAddress } from 'utils/smartAccount/addressIdentity';

import { projectFrameAccount } from './frameSiteAccounts';
import { clearProviderCache } from './message-handler/provider-cache';

const dispatchPropertyChange = async (id: string) => {
  if (!chrome.tabs || !chrome.runtime?.id) return;
  const tabs = await new Promise<chrome.tabs.Tab[]>((resolve) => {
    chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (result) => {
      resolve(chrome.runtime.lastError ? [] : result || []);
    });
  });
  await Promise.allSettled(
    tabs
      .filter((tab) => tab.id !== undefined && getDappOrigin(tab.url || ''))
      .map((tab) =>
        chrome.tabs.sendMessage(
          tab.id!,
          { id, data: { method: id, params: { type: id } } },
          { frameId: 0 }
        )
      )
  );
};

/** Browser discovery and document attestation are transport responsibilities. */
const resolveDelivery = async (
  origin: string,
  id: string,
  paymentActive?: (address: string) => Promise<boolean>
) => {
  if (!chrome.tabs || !chrome.scripting || !chrome.runtime?.id) return null;
  const tabs = await new Promise<chrome.tabs.Tab[]>((resolve) => {
    chrome.tabs.query({ url: `${origin}/*` }, (result) => {
      resolve(chrome.runtime.lastError ? [] : result || []);
    });
  });
  const targets = tabs.filter(
    (tab, index) =>
      getDappOrigin(tab.url || '') === origin &&
      index === tabs.findIndex((other) => other.id === tab.id)
  );
  if (targets.length === 0) return null;
  return async (prepare: () => DappSessionEvent, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    const address = publishedP2MRAddress(prepare().params);
    const active =
      !address || (await paymentActive?.(address).catch(() => false));
    await Promise.allSettled(
      targets.map(async (tab) => {
        if (!isCurrent() || !tab.id) return;
        let event = prepare();
        const currentAddress = publishedP2MRAddress(event.params);
        if (currentAddress && currentAddress !== address) return;
        if (currentAddress && !active) {
          event = {
            method: event.method,
            params: Array.isArray(event.params)
              ? []
              : typeof event.params === 'string'
              ? null
              : { isUnlocked: true, accounts: [], xpub: null },
          };
        }
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'ISOLATED',
          func: (eventJson, approvedOrigin, eventName) => {
            if (self.origin !== approvedOrigin) return;
            window.dispatchEvent(
              new CustomEvent(eventName, { detail: eventJson })
            );
          },
          args: [
            JSON.stringify({ id, data: event }),
            origin,
            providerEventName('paliNotification'),
          ],
        });
      })
    );
  };
};

/** The extension adapter supplies public state and browser transport to one shared owner. */
const DAppController = (
  isWalletUnlocked: () => boolean,
  getWalletStateGeneration: () => number,
  paymentActive?: (address: string) => Promise<boolean>
): IDAppController => {
  if (
    typeof isWalletUnlocked !== 'function' ||
    typeof getWalletStateGeneration !== 'function'
  )
    throw new TypeError('Wallet authority callbacks are required');
  const sessions = createDappSessions({
    wallet() {
      const { vault, vaultGlobal } = store.getState();
      return {
        generation: getWalletStateGeneration(),
        unlocked: isWalletUnlocked(),
        network: vault.activeNetwork,
        isBitcoinBased: vault.isBitcoinBased,
        activeSlip44: vaultGlobal?.activeSlip44,
      };
    },
    account(id, type) {
      const account = store.getState().vault.accounts[type]?.[id];
      return account && removeXprv(account);
    },
    projectAccount: (account, grant, network) =>
      projectFrameAccount(account, grant, network, getWalletStateGeneration()),
    canPublishAccount: (account, type, network) =>
      canPublishAccountAddress(account, type, network.chainId),
    isAccountAvailable: (account, type, network) =>
      isAccountCompatibleWithNetwork(account, type, network) &&
      canPublishAccountAddress(account, type, network.chainId),
    permissions: dappPermissionPort,
    resolveDelivery: (origin, id) => resolveDelivery(origin, id, paymentActive),
    providerAvailability: dispatchPropertyChange,
    notifyConnection: (origin, connected) =>
      notificationManager.notifyDappConnection(origin, connected),
    clearProviderCache,
    now: () => Date.now(),
    reportError: (operation, error) =>
      console.error(`[DAppController] ${operation}:`, error),
  });
  return {
    ...sessions,
    setup(sender) {
      const origin =
        sender && matchAttestedDappOrigin(sender.url, sender.origin);
      if (origin) sessions.setup(origin);
    },
    hasWindow: sessions.hasApproval,
    setHasWindow: sessions.setApprovalOpen,
    getState: () => removeSensitiveDataFromVault(store.getState().vault),
    getNetwork() {
      const network = { ...store.getState().vault.activeNetwork };
      delete network.apiUrl;
      delete network.url;
      return network;
    },
  };
};
export default DAppController;
