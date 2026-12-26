import {
  AbiCoder,
  TypedDataEncoder,
  hashMessage,
  formatUnits,
  keccak256,
  ZeroAddress,
  ZeroHash,
  concat,
  hexlify,
  id,
  isHexString,
  sha256,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { frameSiteNetwork, frameSiteOrigin } from '../shared/frameSite.ts';
import {
  readFrameWeb3Message,
  receiverFields,
  transferFields,
  type FrameWeb3Message,
} from '../shared/frameWeb3.ts';
import {
  nevmFrameNetwork,
  type NevmFrameNetwork,
} from '../shared/nevmFrameNetwork.ts';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { pairPrivateGuardianFrameRpc } from './eip8141PrivateRpc.mjs';
import { frameHdRoot } from './frameHdRoot.ts';
import { frameOwnerKeys } from './frameOwnerKeys.ts';
import { guardianDeployment } from './guardianDeployment.mjs';
import { frameNetworkTransport } from './guardianNetwork.ts';
import { guardianVerifier } from './guardianVerifier.ts';
import { pairNevmWalletRpc } from './nevmFrame.mjs';
import { checkBridgeRegistration } from './nevmFrameBridge.mjs';
import type { NevmFrameReview } from './nevmFrameService.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

type Options = {
  address: string;
  checkDocument(): Promise<void>;
  current(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  index: number;
  network: NevmFrameNetwork;
  origin: string;
  params: readonly unknown[];
  phrase: string;
  run: RunSentryCrypto;
};

type Snapshot = {
  address: string;
  commitment: string | null;
  deployment?: { data: string; factory: string };
  rotation: bigint;
};
const zero = BigInt(0);

export function messageAuthorization(
  digest: string,
  chainId: number,
  account: string,
  rotation: bigint
) {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'uint64', 'bytes32'],
      [
        id('Syscoin/Frame/SHRINCS/Message/v1'),
        chainId,
        account,
        rotation,
        digest,
      ]
    )
  );
}

function typedDigest(input: FrameWeb3Message, origin: string) {
  if (input.purpose === 'siwe') return hashMessage(input.message);
  if (input.purpose === 'transfer')
    return TypedDataEncoder.hash(
      { name: 'Syscoin Bridge', version: '1', chainId: input.chainId },
      { BridgeTransfer: [...transferFields] },
      input.fields
    );
  return TypedDataEncoder.hash(
    { name: 'zkSYS Bridge', version: '1', chainId: input.chainId },
    { BridgeRecipient: receiverFields },
    {
      origin,
      sourceChainId: input.sourceChainId,
      sourceAccount: input.sourceAccount,
      destinationChainId: input.chainId,
      destinationGenesis: input.destinationGenesis,
      recipient: input.sender,
      challenge: input.challenge,
      expiresAt: input.expiresAt,
    }
  );
}

function web3Review(
  input: FrameWeb3Message,
  origin: string,
  state: Snapshot
): NevmFrameReview {
  if (input.purpose === 'transfer') {
    const f = input.fields;
    const outbound = f.direction === 'sys-to-nevm';
    return {
      title: 'Create bridge transfer',
      button: 'Sign request',
      description:
        'Register this transfer with Syscoin Bridge. No gas is charged. Sending funds requires separate approval.',
      rows: [
        { label: 'Requesting site', value: origin },
        {
          label: 'Network',
          value:
            input.chainId === 57
              ? 'Syscoin NEVM · 57'
              : 'Tanenbaum NEVM · 5700',
        },
        {
          label: 'Direction',
          value: outbound ? 'Syscoin → NEVM' : 'NEVM → Syscoin',
        },
        {
          label: 'Amount',
          value: formatUnits(f.amountBaseUnits, 8) + ' ' + f.sourceAsset,
        },
        { label: 'From', value: outbound ? f.utxoAddress : state.address },
        { label: 'To', value: outbound ? state.address : f.utxoAddress },
        { label: 'Transfer ID', value: f.transferId },
        {
          label: 'Expires',
          value: new Date(Number(f.expiresAtMs)).toISOString(),
        },
        { label: 'Vault', value: f.vault },
        { label: 'Relay', value: f.relay },
      ],
    };
  }
  const signIn = input.purpose === 'siwe';
  return {
    title: signIn
      ? 'Sign in with your Frame account'
      : 'Confirm your receiving address',
    button: signIn ? 'Sign in' : 'Confirm address',
    description: signIn
      ? 'Sign the message below to sign in. No funds move and no payment key is used.'
      : 'Confirm control of this receiving address. This does not send or approve a transfer.',
    rows: [
      { label: 'Requesting site', value: origin },
      {
        label: 'Network',
        value:
          input.chainId === 5757
            ? 'zkSYS · 5757'
            : input.chainId === 57
            ? 'Syscoin NEVM · 57'
            : 'Tanenbaum NEVM · 5700',
      },
      { label: 'Frame account', value: state.address },
      ...(input.purpose === 'siwe'
        ? [{ label: 'Sign-in message', value: input.message }]
        : [
            { label: 'Application', value: 'zkSYS Bridge' },
            { label: 'Source chain ID', value: String(input.sourceChainId) },
            { label: 'Sending account', value: input.sourceAccount },
            { label: 'Destination genesis', value: input.destinationGenesis },
            { label: 'Challenge', value: input.challenge },
            {
              label: 'Expires',
              value: new Date(input.expiresAt * 1000).toISOString(),
            },
          ]),
    ],
  };
}

export async function openWeb3FrameMessage(
  options: Options & { method: string; sender: string }
) {
  const target = frameSiteNetwork(options.network);
  if (!target || !frameSiteOrigin(options.network, options.origin))
    throw Error('Frame signing unavailable.');
  const input = readFrameWeb3Message(
    options.method,
    options.params,
    target.chainId,
    options.origin,
    options.sender,
    target.genesis
  );
  if (input.purpose === 'transfer') {
    const bridge = nevmFrameNetwork(options.network, options.origin);
    if (
      !bridge ||
      bridge.pins.chainId !== target.chainId ||
      bridge.url !== target.url
    )
      throw Error('This bridge is unavailable on the selected network.');
    checkBridgeRegistration(input.fields, bridge.pins);
  }
  const review = await prepareMessage(options, input, target);
  return {
    ...review,
    async confirm(): Promise<string> {
      const signed = await review.confirm();
      const inner = concat([
        signed.paymentHash,
        signed.publicKey,
        signed.signature,
      ]);
      if (!signed.deployment) return inner;
      // ERC-6492 lets a verifier simulate CREATE2, without funding or sending
      // a transaction. The factory and exact init code come from the local profile.
      return concat([
        AbiCoder.defaultAbiCoder().encode(
          ['address', 'bytes', 'bytes'],
          [signed.deployment.factory, signed.deployment.data, inner]
        ),
        '0x' + '6492'.repeat(16),
      ]);
    },
  };
}

async function prepareMessage(
  options: Options,
  input: FrameWeb3Message,
  target: NonNullable<ReturnType<typeof frameSiteNetwork>>
) {
  const { origin, current, run, checkDocument } = options;
  current();
  const { genesis, url } = target;
  const root = frameHdRoot(
    options.phrase,
    options.index,
    options.address,
    input.chainId,
    genesis
  );
  let closed = false,
    claimed = false;
  function close() {
    closed = true;
    root.fill(0);
  }
  function check() {
    current();
    if (closed || Date.now() >= input.expiresAt * 1000)
      throw Error('Frame message expired.');
  }
  async function live() {
    check();
    await checkDocument();
    check();
  }
  const chain = BigInt(input.chainId);
  const { opening, key, credential } = frameOwnerKeys(root, chain, run, check);
  try {
    await live();
    const initialOwner = await opening(zero);
    const { request } = frameNetworkTransport(genesis, url, options.fetch);
    const client =
      target.chainId === 5757
        ? pairPrivateGuardianFrameRpc(request, {
            ...guardianDeployment,
            expectedGenesisHash: genesis,
          })
        : undefined;
    async function read(): Promise<Snapshot> {
      await live();
      const header = (await request('eth_getBlockByNumber', [
        'finalized',
        false,
      ])) as { hash: string; number: string };
      if (
        !isHexString(header?.hash, 32) ||
        header.hash === ZeroHash ||
        !/^0x(0|[1-9a-f][0-9a-f]*)$/.test(header.number)
      )
        throw Error('A finalized Frame block is required.');
      let address: string;
      let deployment: { data: string; factory: string };
      let stable, tip;
      if (client) {
        const account = prepareNativeAccountDeployment(
          guardianDeployment,
          ZeroHash,
          initialOwner,
          chain
        );
        address = account.sender;
        deployment = account;
        [stable, tip] = await Promise.all([
          client.readAccount(address, header.hash),
          client.readAccount(address),
        ]);
        for (const state of [stable, tip]) {
          if (
            state.validator !== ZeroAddress ||
            state.guardian.frozen ||
            state.guardian.approvalCommitment !== ZeroHash ||
            state.guardian.recovery !== ZeroAddress
          )
            throw Error('The Frame owner is unavailable.');
        }
      } else {
        if (target?.chainId !== 57 && target?.chainId !== 5700)
          throw Error('Unregistered Frame network.');
        const nevm = await pairNevmWalletRpc(request, target.pins);
        const keys = { initialOwner, userSalt: ZeroHash };
        tip = await nevm.state(keys);
        address = tip.account.sender;
        const account = nevm.deployment(keys);
        if (account.sender !== address)
          throw Error('The NEVM account profile changed.');
        deployment = account;
        stable = await nevm.finalizedOwner(address, header.hash);
      }
      const again = (await request('eth_getBlockByNumber', [
        header.number,
        false,
      ])) as { hash: string; number: string };
      if (
        again?.hash !== header.hash ||
        again.number !== header.number ||
        stable.rotation !== tip.rotation ||
        stable.commitment !== tip.commitment ||
        stable.deployed !== tip.deployed
      )
        throw Error('Wait for the current Frame owner to finalize.');
      await live();
      return Object.freeze({
        address,
        deployment: stable.deployed
          ? undefined
          : { factory: deployment.factory, data: deployment.data },
        rotation: stable.rotation,
        commitment: stable.commitment,
      });
    }
    const state = await read();
    const owner =
      state.rotation === zero ? initialOwner : await opening(state.rotation);
    if (input.sender.toLowerCase() !== state.address.toLowerCase())
      throw Error('Reconnect the current Frame account.');
    const { publicKey: paymentKey, salt } = owner;
    const publicKey = await credential(state.rotation);
    if (sha256(publicKey) !== salt || paymentKey === publicKey)
      throw Error('Frame message key unavailable.');
    const paymentHash = sha256(paymentKey);
    if (
      state.commitment !== null &&
      state.commitment !==
        ownerCommitment(chain, state.rotation, salt, paymentKey)
    )
      throw Error('This wallet does not control the current Frame owner.');
    const payload = typedDigest(input, origin);
    const digest = messageAuthorization(
      payload,
      input.chainId,
      state.address,
      state.rotation
    );
    async function unchanged() {
      const fresh = await read();
      if (
        state.address !== fresh.address ||
        state.rotation !== fresh.rotation ||
        !!state.deployment !== !!fresh.deployment ||
        state.commitment !== fresh.commitment
      )
        throw Error('The Frame owner changed. Review the message again.');
    }
    await live();
    return {
      sharing: true as const,
      view: web3Review(input, origin, state),
      close,
      async confirm() {
        if (claimed) throw Error('Frame message already handled.');
        claimed = true;
        try {
          await unchanged();
          const secret = key(state.rotation, 'message');
          let signature: string;
          try {
            const signed = await run<{ signature: string }>(
              {
                type: 'signRegtestShrincsPayment',
                domain: 'private-zksys',
                digest: digest.slice(2),
                secretKey: hexlify(secret).slice(2),
              },
              check
            );
            signature = '0x' + signed.signature;
          } finally {
            secret.fill(0);
          }
          check();
          if (
            !isHexString(signature, 5777) ||
            !signature.startsWith('0xff') ||
            !(await guardianVerifier(run, check)(
              digest,
              concat([publicKey, signature])
            ))
          )
            throw Error('Invalid Frame message signature.');
          await unchanged();
          await live();
          return {
            paymentHash,
            deployment: state.deployment,
            publicKey,
            signature,
          };
        } finally {
          close();
        }
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
