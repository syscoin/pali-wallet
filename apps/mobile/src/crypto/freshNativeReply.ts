import type { PrivateChannel } from '../../../../source/wallet/privateFreshCapability';
export function deliverFreshNativeReply(
  expectedUrl: string,
  event: { url: string; data: string },
  session: { ready(): void; fail(): void; channel: PrivateChannel }
) {
  try {
    if (event.url !== expectedUrl || event.data.length > 12288) throw Error();
    const message = JSON.parse(event.data);
    if (message.ready === true) session.ready();
    else session.channel.onmessage?.({ data: message });
  } catch {
    session.fail();
  }
}

export function retireFreshHostOnState(
  state: string,
  ownedPrompt: () => boolean
) {
  return state !== 'active' && !(state === 'inactive' && ownedPrompt());
}
