import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { mnemonicToSeedSync } from 'bip39';
import {
  HDNodeWallet,
  ZeroHash,
  formatEther,
  formatUnits,
  getAddress,
  hexlify,
  isHexString,
  keccak256,
} from 'ethers';

import {
  isNevmFrameMethod,
  nevmFrameNetwork,
  nevmWalletNetwork,
  type NevmFrameNetwork,
} from '../shared/nevmFrameNetwork.ts';
import { parseNevmPayment, type NevmPayment } from '../shared/nevmPayment.ts';
import { assertJsonWorkBudget } from '../utils/requestPayloadBudget.ts';

import { frameNetworkTransport } from './guardianNetwork.ts';
import { guardianVerifier } from './guardianVerifier.ts';
import {
  NevmPaymentUnavailable,
  pairNevmFrameRpc,
  pairNevmWalletRpc,
} from './nevmFrame.mjs';
import {
  paymentAttempt,
  paymentHistory,
  paymentJournal,
  type NevmHistoryJournal,
} from './nevmPaymentHistory.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

export type {
  NevmHistoryJournal,
  NevmHistoryItem,
} from './nevmPaymentHistory.ts';

export type NevmFrameReview = Readonly<{
  button: string;
  description: string;
  infoOnly?: true;
  rows: readonly { label: string; value: string }[];
  title: string;
}>;

type OwnerOptions = {
  address: string;
  checkDocument(): Promise<void>;
  current(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  index: number;
  network: NevmFrameNetwork;
  onBroadcast?(id: string): void;
  phrase: string;
  run: RunSentryCrypto;
};

type Options = OwnerOptions & {
  method: string;
  origin: string;
  params: readonly unknown[];
};

type Session =
  | {
      kind: 'bridge';
      origin: string;
      registered: NonNullable<ReturnType<typeof nevmFrameNetwork>>;
      transaction?: object;
    }
  | {
      journal: NevmHistoryJournal;
      kind: 'wallet';
      payment: { recipient: string; value: bigint };
      registered: NonNullable<ReturnType<typeof nevmWalletNetwork>>;
    };

const walletSymbol = (chain: number | string) =>
  Number(chain) === 5700 ? 'tSYS' : 'SYS';
const row = (label: string, value: string) => ({ label, value });

type FrameClient = Awaited<ReturnType<typeof pairNevmFrameRpc>>;
type PublicAccount = Awaited<ReturnType<FrameClient['account']>>;
type ReviewedFrame = Awaited<ReturnType<FrameClient['prepare']>>['review'];

const networkName = (chain: string | number) =>
  Number(chain) === 57 ? 'Syscoin NEVM · 57' : 'Tanenbaum NEVM · 5700';

function frameReview(
  origin: string | null,
  account: PublicAccount,
  review?: ReviewedFrame
): NevmFrameReview {
  const rows = [
    ...(origin ? [row('Requesting site', origin)] : []),
    row('Network', networkName(account.chainId)),
    row('Frame account', account.sender),
  ];
  const identity = [
    row('Genesis', account.genesisHash),
    ...(origin
      ? [row('Vault', account.vault), row('Relay', account.relay)]
      : []),
  ];
  if (!review)
    return {
      title: 'Share NEVM Frame account',
      description:
        'The Bridge can see this public address and its activity. You will review each transaction separately.',
      button: 'Share Frame address',
      rows: [...rows, ...identity],
    };
  const { action } = review;
  const symbol = origin ? 'SYS' : walletSymbol(account.chainId);
  const sys = (amount: bigint) => formatEther(amount) + ' ' + symbol;
  let title: string, description: string, button: string;
  if (action.kind === 'payment' && origin === null) {
    title = 'Send ' + symbol + ' from Frame';
    description =
      'This payment uses your NEVM Frame balance and rotates your SHRINCS key. If the recipient rejects the payment, the network can still charge a fee.';
    button = 'Sign and send ' + symbol;
    rows.push(
      row('Frame balance', sys(review.balance)),
      row('Recipient', action.target),
      row('Amount', sys(action.value))
    );
  } else if (action.kind === 'authorize') {
    title = 'Authorize Bridge transfer';
    description =
      'This zero-value transaction publishes the transfer digest on NEVM. It costs a separate fee and rotates your SHRINCS key. Moving funds requires another approval.';
    button = 'Pay fee and authorize';
    rows.push(
      row(
        'Direction',
        action.direction === 'sys-to-nevm' ? 'Syscoin → NEVM' : 'NEVM → Syscoin'
      ),
      row(
        'Transfer amount',
        formatUnits(action.satoshis, 8) + ' ' + action.asset
      ),
      row(
        action.direction === 'sys-to-nevm' ? 'P2MR source' : 'P2MR recipient',
        action.address
      ),
      row('Transfer ID', action.transferId),
      row('First step', action.step),
      row('Expires', new Date(action.expires).toISOString()),
      row('Authorization digest', action.data),
      row('Credential commitment', action.credentialCommitment),
      row('Challenge nonce', action.nonce)
    );
    if (action.commitment !== '-')
      rows.push(row('Payment commitment', action.commitment));
  } else if (action.kind === 'deposit') {
    title = 'Deposit SYS to the Bridge';
    description =
      'The vault locks this SYS for the displayed Syscoin payment address. Confirm the address before you sign. Claiming on Syscoin is a separate step.';
    button = 'Sign and deposit SYS';
    rows.push(
      row('P2MR recipient', action.address),
      row('Payment commitment', action.commitment)
    );
  } else if (action.kind === 'relay') {
    title = 'Relay SYSX burn';
    description =
      'Submit the Syscoin burn proof for this Frame account. The Relay verifies the proof on chain. Even a failed call can cost a fee and rotate your key.';
    button = 'Pay fee and relay';
    rows.push(
      row('Burn amount', formatUnits(action.satoshis, 8) + ' SYSX'),
      row('Syscoin burn transaction', action.burn),
      row('NEVM reference block', String(action.block))
    );
  } else throw Error('Unknown Frame action.');
  rows.push(
    ...(origin ? [row('Call value', sys(action.value))] : []),
    row('Maximum network fee', sys(review.feeCap)),
    row('Maximum total', sys(action.value + review.feeCap)),
    ...(origin ? [row('Call target', action.target)] : []),
    row(
      'SHRINCS owner rotation',
      String(review.rotation) + ' → ' + String(review.rotation + BigInt(1))
    ),
    row('Transaction nonce', String(review.nonce)),
    row('Gas limit', String(review.maxGas)),
    row('Priority fee per gas', sys(review.tip)),
    ...(origin ? [row('Calldata hash', keccak256(action.data))] : []),
    row('Signing hash', review.signingHash),
    ...identity
  );
  return { title, description, button, rows };
}

function deriveRoot(
  phrase: string,
  index: number,
  address: string,
  chainId: number,
  genesis: string
) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= 0x80000000 ||
    !phrase.trim()
  )
    throw Error('Select a software HD wallet.');
  const seed = mnemonicToSeedSync(phrase);
  try {
    // The existing EVM address identifies the granted HD account only. Its
    // signing key never authorizes a Frame or a Bridge login.
    const account = HDNodeWallet.fromSeed(seed)
      .derivePath("m/44'/60'/0'/0")
      .deriveChild(index);
    if (account.address !== getAddress(address))
      throw Error('Wallet account changed.');
    return hkdf(
      sha256,
      seed,
      'Pali/NEVM/Frame/v1',
      'account/60/' + chainId + '/' + genesis.toLowerCase() + '/' + index,
      48
    );
  } finally {
    seed.fill(0);
  }
}

export async function openNevmFrameReview(options: Options) {
  const { network, origin, method } = options;
  options.current();
  const registered = nevmFrameNetwork(network, origin);
  if (!registered || !isNevmFrameMethod(method))
    throw Error(
      'NEVM Frame bridging is unavailable for this site and network.'
    );
  const sharing = method === 'pali_getFrameAccount';
  assertJsonWorkBudget(options.params);
  if (
    !Array.isArray(options.params) ||
    options.params.length !== (sharing ? 0 : 1)
  )
    throw Error('Invalid Frame request.');
  const transaction = sharing
    ? undefined
    : Object.freeze({ ...(options.params[0] as object) });
  return openOwner(options, {
    kind: 'bridge',
    registered,
    origin,
    transaction,
  });
}

/** This entry point belongs to the wallet's authenticated Send screen only. */
export async function openNevmWalletReview(
  options: OwnerOptions & { journal: NevmHistoryJournal; payment: NevmPayment }
) {
  options.current();
  const registered = nevmWalletNetwork(options.network);
  if (!registered) throw Error('NEVM Frame payments are unavailable.');
  const payment = parseNevmPayment(options.payment);
  if (!payment) throw Error('Enter a valid NEVM recipient and SYS amount.');
  const session = await openOwner(options, {
    kind: 'wallet',
    journal: options.journal,
    registered,
    payment,
  });
  if (session.sharing) {
    session.close();
    throw Error('Expected a SYS payment.');
  }
  return session;
}

/** A read never opens a signing session or retries a past dispatch. */
export async function readNevmWalletHistory(
  options: Omit<OwnerOptions, 'run' | 'onBroadcast'> & {
    journal: NevmHistoryJournal;
  }
) {
  const { current, checkDocument, phrase, index, address, journal } = options;
  current();
  const registered = nevmWalletNetwork(options.network);
  if (!registered) throw Error('NEVM Frame payments are unavailable.');
  const { pins, url } = registered;
  await checkDocument();
  current();
  const root = deriveRoot(
    phrase,
    index,
    address,
    pins.chainId,
    pins.genesisHash
  );
  const entries = await paymentJournal(journal, root, current).finally(() =>
    root.fill(0)
  );
  current();
  // The saved IDs must remain usable if the RPC stops responding. Share
  // one deadline across discovery, receipts and inclusion checks.
  const budget = new AbortController();
  const rpc = frameNetworkTransport(pins.genesisHash, url, (endpoint, init) => {
    current();
    if (budget.signal.aborted) throw Error('Frame history refresh ended.');
    return (options.fetch ?? fetch)(endpoint, {
      ...init,
      signal: budget.signal,
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      budget.abort();
      resolve(null);
    }, 8000);
  });
  try {
    const items = await paymentHistory(entries, pins, async (name, args) => {
      current();
      if (budget.signal.aborted) throw Error('Frame history refresh ended.');
      return Promise.race([rpc.request(name, args), timeout]);
    });
    await checkDocument();
    current();
    return items;
  } finally {
    clearTimeout(timer);
    budget.abort();
  }
}

/** The host owns the authenticated wallet and document lifetime. Only the
 * public view leaves this session before the final decision. */
async function openOwner(options: OwnerOptions, session: Session) {
  const { index, address, run, current, checkDocument, onBroadcast } = options;
  const { pins, url } = session.registered;
  const origin = session.kind === 'bridge' ? session.origin : null;
  const transport = frameNetworkTransport(pins.genesisHash, url, options.fetch);
  const root = deriveRoot(
    options.phrase,
    index,
    address,
    pins.chainId,
    pins.genesisHash
  );
  let closed = false,
    claimed = false;
  let dispatch: { id: string; raw: string; sender: string } | undefined;
  let expires = Date.now() + 300_000;
  const close = () => {
    closed = true;
    dispatch = undefined;
    root.fill(0);
  };
  const check = () => {
    current();
    if (closed || Date.now() >= expires) throw Error('Frame approval expired.');
  };
  const live = async () => {
    check();
    await checkDocument();
    check();
  };
  const request = async (name: string, args: unknown[]) => {
    check();
    if (name === 'eth_sendRawTransaction') {
      const sent = dispatch;
      dispatch = undefined;
      if (!sent || args.length !== 1 || sent.raw !== args[0])
        throw Error('Unreviewed Frame.');
      await live();
      if (session.kind === 'wallet') {
        const attempt = paymentAttempt(
          sent,
          pins,
          session.payment,
          sent.sender
        );
        await paymentJournal(session.journal, root, check, attempt);
        await live();
      }
      onBroadcast?.(sent.id);
      check();
    }
    return transport.request(name, args);
  };
  // A stateless signature avoids sharing or repurposing any compact slot
  // reservations across bridged chains, backups or restored devices.
  const key = (rotation: bigint, label: string, bytes: number) => {
    check();
    return hkdf(
      sha256,
      root,
      'shrincs-private-v1',
      'owner/' + rotation + '/' + label,
      bytes
    );
  };
  async function opening(rotation: bigint) {
    const secret = key(rotation, 'key', 48);
    try {
      const { publicKey } = await run<{ publicKey: string }>(
        {
          type: 'deriveRegtestShrincsPayment',
          domain: 'private-zksys',
          secretKey: hexlify(secret).slice(2),
        },
        check
      );
      if (!isHexString('0x' + publicKey, 48)) throw Error('Invalid Frame key.');
      return Object.freeze({
        publicKey: '0x' + publicKey,
        salt: hexlify(key(rotation, 'salt', 32)),
      });
    } finally {
      secret.fill(0);
    }
  }
  try {
    await live();
    const client = await (session.kind === 'bridge'
      ? pairNevmFrameRpc(request, pins)
      : pairNevmWalletRpc(request, pins));
    const initialOwner = await opening(BigInt(0));
    const birth = { initialOwner, userSalt: ZeroHash };
    check();
    if (session.kind === 'bridge' && !session.transaction) {
      root.fill(0);
      const account = await client.account(birth);
      await live();
      return {
        sharing: true as const,
        view: frameReview(origin, account),
        close,
        async confirm() {
          if (claimed) throw Error('Frame request already handled.');
          claimed = true;
          try {
            await live();
            return account;
          } finally {
            close();
          }
        },
      };
    }
    const { account, rotation } = await client.pairedOwner(birth);
    const owner =
      rotation === BigInt(0) ? initialOwner : await opening(rotation);
    const nextOwner = await opening(rotation + BigInt(1));
    const { review, authorize } = await client.prepare({
      ...birth,
      owner,
      nextOwner,
      signatureBytes: 5777,
      ...(session.kind === 'bridge'
        ? { transaction: session.transaction }
        : { payment: session.payment }),
    });
    check();
    if (review.rotation !== rotation || review.sender !== account.sender)
      throw Error('Frame owner changed.');
    if (review.action.kind === 'authorize') {
      if (review.action.origin !== origin)
        throw Error('Bridge origin changed.');
      expires = Math.min(expires, review.action.expires);
    }
    await live();
    return {
      sharing: false as const,
      view: frameReview(origin, account, review),
      close,
      async confirm() {
        if (claimed) throw Error('Frame request already handled.');
        claimed = true;
        try {
          await live();
          const signed = await authorize({
            async approve(reviewed: ReviewedFrame) {
              await live();
              return reviewed === review;
            },
            async sign(digest: string, size: number) {
              await live();
              if (review.signingHash !== digest || size !== 5777)
                throw Error('Frame digest changed.');
              const secret = key(rotation, 'key', 48);
              try {
                const { signature } = await run<{ signature: string }>(
                  {
                    type: 'signRegtestShrincsPayment',
                    domain: 'private-zksys',
                    digest: digest.slice(2),
                    secretKey: hexlify(secret).slice(2),
                  },
                  check
                );
                check();
                return '0x' + signature;
              } finally {
                secret.fill(0);
              }
            },
            verify: guardianVerifier(run, check),
          });
          check();
          dispatch = { raw: signed.raw, id: signed.id, sender: account.sender };
          const result = await client.broadcast(signed.raw);
          await live();
          return result;
        } finally {
          close();
        }
      },
    };
  } catch (error) {
    close();
    if (session.kind === 'wallet' && error instanceof NevmPaymentUnavailable) {
      current();
      await checkDocument();
      current();
      const { shortfall, balance, sender } = error;
      const symbol = walletSymbol(pins.chainId);
      const sys = (amount: bigint) => formatEther(amount) + ' ' + symbol;
      const view: NevmFrameReview = {
        infoOnly: true,
        title: shortfall
          ? 'More ' + symbol + ' needed'
          : 'Wait for your pending transaction',
        description: shortfall
          ? 'Reduce the amount or add ' +
            symbol +
            ' to this Frame address on the network shown. The balance must also cover the maximum fee.'
          : 'The network is still updating this account. Check its activity before making another payment.',
        button: '',
        rows: [
          row('Network', networkName(pins.chainId)),
          row('Frame account', sender),
          row('Frame balance', sys(balance)),
          ...(shortfall
            ? [row('Additional ' + symbol + ' needed', sys(shortfall))]
            : []),
        ],
      };
      return {
        sharing: false as const,
        close,
        view,
        async confirm(): Promise<never> {
          throw Error('No payment to sign.');
        },
      };
    }
    throw error;
  }
}
