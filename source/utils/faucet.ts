import { boundedResponseText, cancelResponseBody } from '../shared/boundedHttp';

export const FAUCET_REQUEST_TIMEOUT_MS = 15_000;

const getChainName = (chainId: number): string => {
  switch (chainId) {
    case 57:
      return 'nevm-mainnet';
    case 5700:
      return 'nevm-testnet';
    case 57000:
      return 'rollux-testnet';
    case 570:
      return 'rollux-mainnet';
    default:
      return '';
  }
};

export const claimFaucet = async (
  chainId: number,
  walletAddress: string,
  signal?: AbortSignal
) => {
  const chainName = getChainName(chainId);
  const cancelled = () =>
    Object.assign(new Error('Faucet request cancelled'), {
      code: 'PALI_FAUCET_CANCELLED',
    });
  if (signal?.aborted) return cancelled();
  const request = new AbortController();
  let rejectWait: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => {
    rejectWait = reject;
  });
  const cancel = () => {
    rejectWait(cancelled());
    request.abort();
  };
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    rejectWait(
      Object.assign(new Error('Faucet request timed out'), {
        code: 'PALI_FAUCET_TIMEOUT',
      })
    );
    request.abort();
  }, FAUCET_REQUEST_TIMEOUT_MS);
  try {
    // The timeout and account switch must also cancel a stalled response body.
    return await Promise.race([
      fetch(
        `https://chains.tools/api/faucet/claim?networkKey=${chainName}&walletAddress=${walletAddress}`,
        {
          method: 'GET',
          signal: request.signal,
          headers: { Accept: 'application/json, text/plain, */*' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        }
      ).then(async (response) => {
        if (!response.ok) {
          cancelResponseBody(response);
          throw Object.assign(
            new Error(`Request failed with status code ${response.status}`),
            { response: { status: response.status } }
          );
        }
        const text = await boundedResponseText(response, request.signal);
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      }),
      interrupted,
    ]);
  } catch (err) {
    return err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    request.abort();
  }
};

// External fallback faucet portal. The integrated provider is unavailable (#714),
// so we guide users to the official faucet hub which provides updated instructions/links.
export const getExternalFaucetUrl = (): string =>
  // Keep generic to avoid stale deep-links; the faucet hub can route appropriately.
  'https://faucet.syscoin.org';
