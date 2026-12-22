import { SENTRY_NETWORKS } from './sentryNetworks.ts';

/** Only the pinned, public dashboard is a setup destination. Custom data service
 * origins are not necessarily registration sites. Never include wallet data. */
export function sentrySetupUrl(
  settings: { network: string; serviceUrl: string } | undefined | null
): string | undefined {
  const origin = SENTRY_NETWORKS.mainnet.defaultServiceUrl;
  return settings?.network === 'mainnet' && settings.serviceUrl === origin
    ? `${origin}/nodes?setup=register`
    : undefined;
}
