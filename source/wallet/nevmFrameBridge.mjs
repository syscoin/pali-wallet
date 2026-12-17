import { bech32m } from 'bech32';
import {
  Transaction,
  address as bitcoinAddress,
  crypto,
  opcodes,
  script,
} from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import {
  Interface,
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  id,
  isHexString,
} from 'ethers';
import {
  deserializeAllocationBurn,
  serializeAssetAllocations,
  serializeAllocationBurn,
} from 'syscointx-js/bufferutilsassets.js';

import {
  SENTRY_NETWORKS,
  canonicalSentryNetwork,
} from '../shared/sentryNetworks.ts';

const abi = new Interface([
  'function freezeBurnP2MR(uint256,address,uint256,bytes32)',
  'function relayTx(uint64,bytes,uint256,uint256[],bytes,bytes,uint256[])',
]);
const identity = '0x0000000000000000000000000000000000000004';
const hash = /^[0-9a-f]{64}$/;
const maxSatoshis = 999999999999999999n;
const required = (condition) => {
  if (!condition) throw Error('Invalid NEVM Frame bridge request.');
};

function paymentAddress(network, commitment) {
  required(hash.test(commitment) && commitment !== ZeroHash.slice(2));
  // The native Bridge freezes to a SHRINCS (0xc4) payment leaf. The
  // general P2MR helper on legacy wallets builds a different SLH leaf.
  const leaf = crypto.taggedHash(
    'TapLeaf',
    Buffer.concat([
      Buffer.from([0xc4, 68, 0x53, 32]),
      Buffer.from(network.genesisHash, 'hex').reverse(),
      Buffer.from([32]),
      Buffer.from(commitment, 'hex'),
      Buffer.from([0xac]),
    ])
  );
  const sibling = crypto.taggedHash('TapLeaf', Uint8Array.of(0xc0, 1, 0x6a));
  const branch = crypto.taggedHash(
    'TapBranch',
    Buffer.concat([leaf, sibling].sort(Buffer.compare))
  );
  return bitcoinAddress.toBech32(branch, 2, network.encoding.bech32Hrp);
}

// A zero-value identity call publicly commits to *one* canonical creation
// intent. Never turn this into a site-supplied opaque 32-byte signing API.
function authorization(message, account, network) {
  required(
    typeof message === 'string' &&
      message.length <= 2048 &&
      /^[ -~\n]+$/.test(message)
  );
  const lines = message.split('\n');
  const read = (label) => {
    const line = lines.shift();
    required(line?.startsWith(label + ': '));
    return line.slice(label.length + 2);
  };
  required(lines.shift() === 'Syscoin Bridge Frame transfer creation v1');
  const origin = read('Origin');
  required(origin.startsWith('https://') && new URL(origin).origin === origin);
  required(read('NEVM chain ID') === String(network.chainId));
  required(read('Genesis') === account.genesisHash.toLowerCase());
  required(read('Vault') === account.vault.toLowerCase());
  required(read('Relay') === account.relay.toLowerCase());
  const transferId = read('Transfer ID');
  required(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
      transferId
    )
  );
  const direction = read('Direction');
  required(read('Frame sender') === account.sender.toLowerCase());
  const address = read('P2MR address');
  const { prefix, words } = bech32m.decode(address);
  required(
    address === address.toLowerCase() &&
      prefix === network.encoding.bech32Hrp &&
      words[0] === 2 &&
      bech32m.fromWords(words.slice(1)).length === 32
  );
  const commitment = read('Payment commitment');
  const amount = read('Amount in base units');
  required(/^[1-9]\d{0,17}$/.test(amount));
  const asset = read('Source asset');
  const step = read('Initial step');
  if (direction === 'nevm-to-sys') {
    required(
      asset === 'SYS' &&
        step === 'freeze-burn-sys' &&
        paymentAddress(network, commitment) === address
    );
  } else {
    required(
      direction === 'sys-to-nevm' &&
        commitment === '-' &&
        ((asset === 'SYSX' && step === 'burn-sysx') ||
          (asset === 'SYS' && step === 'burn-sys'))
    );
  }
  const credentialCommitment = read('Transfer credential commitment');
  const nonce = read('Nonce');
  const expiry = read('Expires');
  required(
    hash.test(credentialCommitment) &&
      hash.test(nonce) &&
      /^\d{13}$/.test(expiry) &&
      Number(expiry) > Date.now() &&
      lines.length === 0
  );
  return {
    origin,
    transferId,
    direction,
    address,
    commitment,
    satoshis: BigInt(amount),
    asset,
    step,
    credentialCommitment,
    nonce,
    expires: Number(expiry),
  };
}

function decode(name, data) {
  const fields = abi.decodeFunctionData(name, data);
  required(abi.encodeFunctionData(name, fields) === data);
  return fields;
}

// Interpret the actual stripped v141 burn, including the allocation assigned
// to OP_RETURN. The Relay verifies inclusion and uniqueness on chain.
function relayBurn(raw, sender) {
  const tx = Transaction.fromHex(raw.slice(2));
  required(
    tx.version === 141 &&
      tx.ins.length > 0 &&
      tx.ins.length < 100 &&
      tx.outs.length < 10 &&
      !tx.hasWitnesses() &&
      !tx.isCoinbase() &&
      '0x' + tx.toHex() === raw
  );
  const outputs = tx.outs.flatMap((output, i) =>
    output.script[0] === opcodes.OP_RETURN ? [i] : []
  );
  const index = outputs[0];
  required(outputs.length === 1 && tx.outs[index].value === 0n);
  const parts = script.decompile(tx.outs[index].script);
  required(
    parts?.length === 2 &&
      parts[1] instanceof Uint8Array &&
      parts[1].length <= 160
  );
  const payload = Buffer.from(parts[1]);
  const { allocation, ethaddress } = deserializeAllocationBurn(payload);
  required(
    allocation.length === 1 &&
      allocation[0].assetGuid === '123456' &&
      getAddress(hexlify(ethaddress)) === sender
  );
  const values = allocation[0].values;
  required(
    values.every(({ n }) => n >= 0 && n < tx.outs.length) &&
      new Set(values.map(({ n }) => n)).size === values.length
  );
  const satoshis = BigInt(
    values.find(({ n }) => n === index)?.value.toString() ?? '0'
  );
  required(
    satoshis > 0n &&
      satoshis <= maxSatoshis &&
      payload.equals(
        Buffer.concat([
          serializeAssetAllocations(allocation),
          serializeAllocationBurn({ ethaddress }),
        ])
      )
  );
  return { burn: tx.getId(), satoshis };
}

export function parseBridgeRequest(transaction, account) {
  const network =
    SENTRY_NETWORKS[canonicalSentryNetwork(Number(account.chainId))];
  required(network && account.chainId === '0x' + network.chainId.toString(16));
  const { chainId, genesisHash, from, to, data, action } = transaction;
  const keys = [
    'chainId',
    'genesisHash',
    'from',
    'to',
    'value',
    'data',
    'action',
  ];
  if (action === 'authorize') keys.push('message');
  required(
    Object.keys(transaction).length === keys.length &&
      keys.every(
        (k) =>
          Object.hasOwn(transaction, k) && typeof transaction[k] === 'string'
      )
  );
  const sender = getAddress(account.sender);
  required(
    chainId === account.chainId &&
      genesisHash === account.genesisHash &&
      getAddress(from) === sender &&
      isHexString(data, true) &&
      data.length <= 262146 &&
      /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/.test(transaction.value)
  );
  const value = BigInt(transaction.value);
  const target = getAddress(to);
  const call = { target, value, data: data.toLowerCase() };
  if (action === 'authorize') {
    required(
      value === 0n &&
        target === identity &&
        call.data === id(transaction.message)
    );
    return Object.freeze({
      kind: 'authorize',
      ...call,
      ...authorization(transaction.message, account, network),
    });
  }
  if (action === 'deposit') {
    required(target === getAddress(account.vault));
    const [amount, asset, tokenId, key] = decode('freezeBurnP2MR', call.data);
    required(
      value > 0n &&
        amount === value &&
        asset === ZeroAddress &&
        tokenId === 0n &&
        value % 10000000000n === 0n &&
        value / 10000000000n <= maxSatoshis
    );
    const commitment = key.slice(2);
    return Object.freeze({
      kind: 'deposit',
      ...call,
      commitment,
      address: paymentAddress(network, commitment),
    });
  }
  required(
    action === 'relay' && target === getAddress(account.relay) && value === 0n
  );
  const [block, raw, index, siblings, header, coinbase, branch] = decode(
    'relayTx',
    call.data
  );
  required(
    block > 0n &&
      isHexString(header, 80) &&
      siblings.length <= 32 &&
      siblings.length === branch.length &&
      index > 0n &&
      index < 1n << BigInt(siblings.length) &&
      coinbase.slice(10, 84) === '01' + '00'.repeat(32) + 'ffffffff'
  );
  return Object.freeze({
    kind: 'relay',
    ...call,
    block,
    ...relayBurn(raw, sender),
  });
}
