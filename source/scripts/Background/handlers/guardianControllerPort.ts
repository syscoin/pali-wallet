import { GUARDIAN_PORT } from '../../../shared/guardianPort';
import { assertJsonWorkBudget } from '../../../utils/requestPayloadBudget';
import { guardianWallets } from '../controllers/guardianWallet';
import store from 'state/store';

import { isTrustedExtensionPageSender } from './internalMessageAuthorization';

type Runtime = Pick<
  typeof chrome.runtime,
  'getURL' | 'getContexts' | 'id' | 'onConnect'
>;
type Flow = Awaited<
  ReturnType<typeof import('../controllers/guardianHd').openGuardianFlow>
>;

// Chrome's classic worker must discover the packaged chunk during startup.
const runtimeModule = import(
  /* webpackChunkName: "guardian-hd" */ '../controllers/guardianHd'
).catch(() => undefined);

/** Keep live approvals on the app document's Port. Never replay a disconnected command. */
export function installGuardianControllerPorts(
  wallet: object,
  runtime: Runtime = chrome.runtime
) {
  const host = guardianWallets.get(wallet);
  if (!host) return () => undefined;
  const owners = new Map<string, () => void>();
  const retireAll = () => owners.forEach((retire) => retire());
  host.retire = retireAll;
  const connect = (port: chrome.runtime.Port) => {
    if (port.name !== GUARDIAN_PORT) return;
    const sender = port.sender;
    const popup = sender?.tab === undefined && sender?.frameId === undefined;
    if (
      !sender ||
      !isTrustedExtensionPageSender(sender, runtime) ||
      sender.url?.split('#', 1)[0] !== runtime.getURL('app.html') ||
      (popup
        ? typeof runtime.getContexts !== 'function'
        : sender.frameId !== 0 || !sender.documentId) ||
      owners.size >= 4
    )
      return port.disconnect();

    const { activeAccount, activeNetwork } = store.getState().vault;
    const document = sender.documentId || 'toolbar';
    let verifyPopup = popup;
    let flow: Flow | undefined;
    let busy = false;
    let lastId = 0;
    const retire = () => {
      if (owners.get(document) !== retire) return;
      owners.delete(document);
      unsubscribe();
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(retire);
      flow?.close();
      try {
        port.disconnect();
      } catch {
        /* The document may already be gone. */
      }
    };
    const current = () => {
      if (owners.get(document) !== retire) throw Error();
    };
    async function receive(raw: any) {
      try {
        current();
        assertJsonWorkBudget(raw);
        if (
          busy ||
          raw?.id !== lastId + 1 ||
          Object.keys(raw).length !== 2 ||
          !raw.command ||
          typeof raw.command !== 'object' ||
          Array.isArray(raw.command)
        )
          return retire();
        busy = true;
        const { id, command } = raw;
        lastId = id;
        if (verifyPopup) {
          const matches = (
            await runtime.getContexts({
              tabIds: [-1],
              ...(sender.documentId
                ? { documentIds: [sender.documentId] }
                : {}),
            })
          ).filter(
            (c) =>
              c.documentUrl?.split('#', 1)[0] === runtime.getURL('app.html')
          );
          current();
          if (
            matches.length !== 1 ||
            matches[0].contextType !== 'POPUP' ||
            matches[0].frameId !== 0
          )
            return retire();
          verifyPopup = false;
        }
        let result;
        if (!flow) {
          if (
            command.kind !== 'unlock' ||
            Object.keys(command).length !== 2 ||
            typeof command.password !== 'string' ||
            !command.password
          )
            return retire();
          const api = await runtimeModule;
          current();
          if (!api) throw Error();
          const session = await api.openGuardianFlow(
            host,
            command.password,
            current
          );
          if (owners.get(document) !== retire) return session.close();
          flow = session;
          result = await session.view();
        } else {
          if (command.kind === 'unlock') return retire();
          result = await flow.act(command);
        }
        current();
        assertJsonWorkBudget(result);
        busy = false;
        port.postMessage({ id, result });
      } catch {
        if (owners.get(document) !== retire) return;
        try {
          port.postMessage({
            id: lastId,
            error:
              'Guardian unavailable. Check your account and reopen the wallet.',
          });
        } catch {
          /* The document may already be gone. */
        }
        retire();
      }
    }
    owners.get(document)?.();
    owners.set(document, retire);
    const unsubscribe = store.subscribe(() => {
      const { vault } = store.getState();
      if (
        vault.activeAccount !== activeAccount ||
        vault.activeNetwork !== activeNetwork
      )
        retire();
    });
    port.onDisconnect.addListener(retire);
    port.onMessage.addListener(receive);
  };
  runtime.onConnect.addListener(connect);
  return () => {
    runtime.onConnect.removeListener(connect);
    delete host.retire;
    retireAll();
  };
}
