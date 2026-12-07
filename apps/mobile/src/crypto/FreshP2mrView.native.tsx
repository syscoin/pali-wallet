import { useEffect } from 'react';
import { usePrivateFreshSigner } from './usePrivateFreshSigner';
import { installFreshP2mrHost } from './freshP2mrFactory';
export default function FreshP2mrView() {
  const { host, createP2mr } = usePrivateFreshSigner();
  useEffect(() => installFreshP2mrHost(createP2mr), [createP2mr]);
  return host;
}
