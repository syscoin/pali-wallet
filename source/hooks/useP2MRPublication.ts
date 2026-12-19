import { useEffect, useState } from 'react';

import { p2mrAddressChain } from '../shared/p2mrPublication';
import { useP2MRAddressPublication } from '../shared/useP2MRAddressPublication';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';

function visible() {
  return document.visibilityState !== 'hidden';
}

export function useP2MRPublication(
  address: string | undefined,
  scope: string,
  chainId?: number
) {
  const chain = p2mrAddressChain(address, chainId);
  const [visibility, setVisibility] = useState(() =>
    typeof document === 'undefined' ? 'hidden' : document.visibilityState
  );
  useEffect(() => {
    if (chain === undefined) return;
    const update = () => setVisibility(document.visibilityState);
    document.addEventListener('visibilitychange', update);
    update();
    return () => document.removeEventListener('visibilitychange', update);
  }, [chain]);
  return useP2MRAddressPublication(
    chain === undefined
      ? undefined
      : JSON.stringify([address, scope, visibility]),
    async () =>
      visible() &&
      (await controllerEmitter(
        ['wallet', 'getP2MRPaymentActive'],
        [address]
      )) === true &&
      visible()
  );
}

export function useP2MRAccountListPublication(
  accounts:
    | Record<string, Record<number, { address?: string }> | undefined>
    | undefined,
  chainId: number | undefined,
  scope: string
) {
  const address = Object.values(accounts || {})
    .flatMap((rows) => Object.values(rows || {}))
    .find(
      (row) =>
        chainId !== undefined &&
        p2mrAddressChain(row?.address, chainId) === chainId
    )?.address;
  const publication = useP2MRPublication(address, scope, chainId);
  return {
    active: publication.active,
    canShow: (candidate?: string) =>
      !p2mrAddressChain(candidate, chainId) ||
      (p2mrAddressChain(candidate, chainId) === chainId &&
        !!address &&
        publication.active),
    check: publication.check,
  };
}
