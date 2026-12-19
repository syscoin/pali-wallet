import { ZeroHash, formatEther, formatUnits, hexlify, keccak256 } from 'ethers';

import {
  isNevmFrameMethod,
  nevmFrameNetwork,
  nevmWalletNetwork,
  type NevmFrameNetwork,
} from '../shared/nevmFrameNetwork.ts';
import { parseNevmPayment, type NevmPayment } from '../shared/nevmPayment.ts';
import { assertJsonWorkBudget } from '../utils/requestPayloadBudget.ts';

import { frameHdRoot as deriveRoot } from './frameHdRoot.ts';
import { openFrameMessage } from './frameMessageService.ts';
import { frameOwnerKeys } from './frameOwnerKeys.ts';
import { frameSiteJournal } from './frameSiteJournal.ts';
import { frameNetworkTransport } from './guardianNetwork.ts';
import type { frameOwnerSlots } from './guardianOrigin.ts';
import { guardianVerifier, signHdFrame } from './guardianVerifier.ts';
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
import { frameSlotSize } from './privateFrameSlots.ts';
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
  journal?: NevmHistoryJournal;
  network: NevmFrameNetwork;
  onBroadcast?(id: string): void;
  phrase: string;
  run: RunSentryCrypto;
  slotsFor?: ReturnType<typeof frameOwnerSlots>;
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
  review?: ReviewedFrame,
  previous?: { id: string; signingHash: string }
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
    ...(review.signatureBytes === frameSlotSize(0)
      ? [row('SHRINCS signature', 'Compact · 548 bytes')]
      : []),
    row('Transaction nonce', String(review.nonce)),
    row('Gas limit', String(review.maxGas)),
    row('Priority fee per gas', sys(review.tip)),
    ...(origin ? [row('Calldata hash', keccak256(action.data))] : []),
    row('Signing hash', review.signingHash),
    ...identity
  );
  if (previous) {
    const same = previous.signingHash === review.signingHash;
    rows.unshift(row('Earlier transaction', previous.id));
    title = same
      ? 'Resubmit signed transaction'
      : 'Replace a submitted transaction';
    button = same ? 'Resubmit' : 'Replace';
    description =
      (same
        ? 'Resend the same signed transaction with its original nonce. '
        : 'Another transaction was signed for this nonce. Either transaction could execute. Check the earlier transaction first. ') +
      description;
  }
  return { title, description, button, rows };
}

export async function openNevmFrameReview(options: Options) {
  const { network, origin, method } = options;
  options.current();
  if (method === 'pali_signFrameMessage') return openFrameMessage(options);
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
  const { opening, key } = frameOwnerKeys(
    root,
    BigInt(pins.chainId),
    run,
    check
  );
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
    const journal = options.journal;
    if (!journal) throw Error('Frame submission history is unavailable.');
    const { account, rotation, nonce } = await client.pairedOwner(birth);
    const prior = await frameSiteJournal(
      journal,
      root,
      pins.genesisHash,
      {
        chainId: BigInt(pins.chainId),
        sender: account.sender,
        nonce,
      },
      check
    )(
      async (previous) =>
        previous && {
          id: previous.id,
          signingHash: previous.signingHash,
          signatureBytes: previous.signatureBytes,
        }
    );
    await live();
    const owner =
      rotation === BigInt(0) ? initialOwner : await opening(rotation);
    const nextOwner = await opening(rotation + BigInt(1));
    const slots = options.slotsFor?.(
      initialOwner.publicKey,
      rotation,
      owner.publicKey
    );
    const eligible = !prior && (await slots?.next()) === 0;
    await live();
    const plan = {
      ...birth,
      owner,
      nextOwner,
      ...(session.kind === 'bridge'
        ? { transaction: session.transaction }
        : { payment: session.payment }),
    };
    // An identical retry can still quote the saved compact proof after the
    // grant has been consumed. A replacement needs its own stateless quote.
    const compactRetry = prior?.signatureBytes === frameSlotSize(0);
    let prepared = await client.prepare(plan, eligible || compactRetry);
    if (
      compactRetry &&
      prepared.review.signatureBytes === frameSlotSize(0) &&
      prepared.review.signingHash !== prior?.signingHash
    ) {
      prepared = await client.prepare(plan);
    }
    const { review, authorize } = prepared;
    check();
    if (
      review.rotation !== rotation ||
      review.nonce !== nonce ||
      review.sender !== account.sender
    )
      throw Error('Frame owner changed.');
    const locked = frameSiteJournal(
      journal,
      root,
      pins.genesisHash,
      review,
      check
    );
    if (review.action.kind === 'authorize') {
      if (review.action.origin !== origin)
        throw Error('Bridge origin changed.');
      expires = Math.min(expires, review.action.expires);
    }
    await live();
    return {
      sharing: false as const,
      view: frameReview(origin, account, review, prior),
      close,
      async confirm() {
        if (claimed) throw Error('Frame request already handled.');
        claimed = true;
        try {
          await live();
          const signed = await locked(async (previous, save) => {
            if (previous?.id !== prior?.id)
              throw Error('Another submission was recorded. Review again.');
            const result = await authorize({
              async approve(reviewed: ReviewedFrame) {
                await live();
                return reviewed === review;
              },
              async sign(digest: string, size: number) {
                await live();
                if (
                  review.signingHash !== digest ||
                  size !== review.signatureBytes
                )
                  throw Error('Frame digest changed.');
                if (previous?.signature) return previous.signature;
                const compact = size === frameSlotSize(0);
                if (compact) {
                  if (!eligible || !slots)
                    throw Error('Missing Frame reservation.');
                  await slots.reserve();
                  await live();
                } else if (size !== frameSlotSize(null))
                  throw Error('Invalid Frame signature size.');
                const secret = key(rotation, 'key');
                try {
                  return await signHdFrame(
                    run,
                    check,
                    hexlify(secret).slice(2),
                    digest,
                    compact ? { index: 0, publicKey: owner.publicKey } : null
                  );
                } finally {
                  secret.fill(0);
                }
              },
              verify: guardianVerifier(run, check),
            });
            await live();
            // An exact retry must match the entire verified envelope. It can
            // neither consume another slot nor nominate a successor again.
            await save(result);
            if (!previous?.signature)
              await slots?.recordSuccessor(nextOwner.publicKey);
            return result;
          });
          // Release the submission lock before taking the payment history lock.
          // Both locks use the same wallet-wide queue on mobile.
          await live();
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
