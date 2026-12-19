import * as ecc from '@bitcoinerlab/secp256k1';
import { findUtxoCoinByRegistration } from '@sidhujag/sysweb3-network/cjs/coin-utils.js';
import http from 'http';
import { syscoin as Syscoin, utils as sys } from 'syscoinjs-lib';
import { bufferUtils } from 'syscointx-js';

import { SYSX_ASSET_GUID } from '../../source/shared/syscoinAssetIds';
import { getSyscoinUTXOTestnetNetwork } from '../../source/utils/defaultNetworks';
import { networkRegistrationFingerprint } from '../../source/utils/networkRegistration';

import { expectedProviderIdentity } from './extensionVersion';
import type { BrowserContext, Page } from '@playwright/test';

// Public synthetic seed. Never use it on a public chain. No real UTXOs exist.
export const UTXO_FIXTURE_SEED =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const UTXO_FIXTURE_PATH = "m/84'/1'/0'/0/0";
export const UTXO_SPONSOR_PATH = "m/84'/1'/1'/0/0";
const network = sys.syscoinNetworks.testnet;
const bitcoin = sys.bitcoinjs;
const genesis = findUtxoCoinByRegistration(
  getSyscoinUTXOTestnetNetwork()
)?.hashGenesisBlock;
if (!genesis) throw new Error('Missing fixture testnet genesis');
const BACKENDS = new Set([
  'https://explorer-blockbook-dev.syscoin.org',
  'https://blockbook-dev.syscoin.org',
]);

export function createUtxoFixture(nativeBalanceSatoshis = '100000') {
  bitcoin.initEccLib(ecc);
  const hd = new sys.HDSigner(UTXO_FIXTURE_SEED, '', true);
  const user = hd.deriveKeypair(UTXO_FIXTURE_PATH);
  const sponsor = hd.deriveKeypair(UTXO_SPONSOR_PATH);
  const recipient = hd.deriveKeypair("m/84'/1'/2'/0/0");
  const payment = (key: any) =>
    bitcoin.payments.p2wpkh({ pubkey: key.publicKey, network });
  const userPayment = payment(user),
    sponsorPayment = payment(sponsor),
    destination = payment(recipient);
  const parent = (script: Buffer, marker: number) => {
    const tx = new bitcoin.Transaction();
    tx.addInput(Buffer.alloc(32, marker), 0);
    tx.addOutput(script, BigInt(nativeBalanceSatoshis));
    return tx;
  };
  const parents = [
    parent(userPayment.output!, 10),
    parent(sponsorPayment.output!, 11),
  ];
  const make = (mixed: boolean) => {
    const psbt = new bitcoin.Psbt({ network });
    psbt.addInput({
      hash: parents[0].getId(),
      index: 0,
      nonWitnessUtxo: parents[0].toBuffer(),
      witnessUtxo: parents[0].outs[0],
      bip32Derivation: [
        {
          masterFingerprint: hd.getMasterFingerprint(),
          path: UTXO_FIXTURE_PATH,
          pubkey: user.publicKey,
        },
      ],
    });
    if (mixed)
      psbt.addInput({
        hash: parents[1].getId(),
        index: 0,
        nonWitnessUtxo: parents[1].toBuffer(),
        witnessUtxo: parents[1].outs[0],
        // The same seed really can sign this account-1 input. Account-0 scope,
        // not missing derivation metadata, must keep the wallet from doing so.
        bip32Derivation: [
          {
            masterFingerprint: hd.getMasterFingerprint(),
            path: UTXO_SPONSOR_PATH,
            pubkey: sponsor.publicKey,
          },
        ],
      });
    psbt.addOutput({ address: destination.address!, value: BigInt(90000) });
    psbt.addOutput({
      address: userPayment.address!,
      value: BigInt(mixed ? 10000 : 9000),
    });
    if (mixed)
      psbt.addOutput({
        address: sponsorPayment.address!,
        value: BigInt(99000),
      });
    return psbt;
  };
  const single = make(false),
    mixed = make(true);
  return {
    nativeBalanceSatoshis,
    userAddress: userPayment.address!,
    userXpub: hd.getAccountXpub(),
    recipientAddress: destination.address!,
    sponsorAddress: sponsorPayment.address!,
    parentTxs: parents,
    single: sys.exportPsbtToJson(single),
    mixed: sys.exportPsbtToJson(mixed),
    // Deliberately unscoped synthetic signer: offline counterfactual only.
    // Never used by the browser journey, which must go through normal Pali.
    signUserOffline: (psbt: any) => hd.sign(psbt),
    finishSponsor: (psbt: any) => {
      psbt.signInput(1, sponsor);
      psbt.finalizeInput(1);
      return psbt;
    },
  };
}

export type UtxoFixture = ReturnType<typeof createUtxoFixture>;

export async function createSysxBurnFixture(fixture: UtxoFixture) {
  const amount = '1000000'; // 0.01 SYSX, held in a dust-sized mint output.
  const asset = {
    assetGuid: SYSX_ASSET_GUID,
    symbol: 'SYSX',
    assetType: 'SYSX',
    decimals: 8,
    maxSupply: '0',
  };
  const mint = new bitcoin.Transaction();
  mint.version = 140;
  mint.addInput(Buffer.alloc(32, 24), 0);
  mint.addOutput(
    bitcoin.address.toOutputScript(fixture.userAddress, network),
    BigInt(294)
  );
  const allocation = bufferUtils.serializeAssetAllocations([
    {
      assetGuid: asset.assetGuid,
      values: [{ n: 0, value: new sys.BN(amount) }],
    },
  ]);
  const proof = bufferUtils.serializeMintSyscoin({
    ethtxid: Buffer.alloc(32),
    blockhash: Buffer.alloc(32),
    txpos: 0,
    txparentnodes: Buffer.alloc(32),
    txpath: Buffer.alloc(1),
    receiptpos: 0,
    receiptparentnodes: Buffer.alloc(32),
    txroot: Buffer.alloc(32),
    receiptroot: Buffer.alloc(32),
  });
  mint.addOutput(
    bitcoin.payments.embed({ data: [Buffer.concat([allocation, proof])] })
      .output!,
    BigInt(0)
  );
  const parents = [mint, fixture.parentTxs[0]];
  const sdk = new Syscoin(undefined, null, network);
  const { psbt, assets } = await sdk.assetAllocationBurn(
    { ethaddress: Buffer.alloc(0) },
    { rbf: true },
    new Map([
      [
        asset.assetGuid,
        {
          changeAddress: fixture.userAddress,
          outputs: [
            { address: fixture.userAddress, value: new sys.BN(amount) },
          ],
        },
      ],
    ]),
    fixture.userAddress,
    new sys.BN(10),
    fixture.userXpub,
    {
      utxos: parents.map((parent, index) => ({
        txid: parent.getId(),
        vout: 0,
        value: parent.outs[0].value.toString(),
        address: fixture.userAddress,
        path: UTXO_FIXTURE_PATH,
        confirmations: 10,
        ...(index === 0 && {
          assetInfo: { assetGuid: asset.assetGuid, value: amount },
        }),
      })),
      assets: [asset],
    }
  );
  const prevouts = psbt.txInputs.map(
    (input: { hash: Uint8Array }, index: number) => {
      const parent = parents.find((tx) =>
        Buffer.from(input.hash).equals(tx.getHash())
      );
      if (!parent) throw new Error('Unexpected burn fixture input');
      psbt.updateInput(index, { nonWitnessUtxo: parent.toBuffer() });
      return { address: fixture.userAddress, value: parent.outs[0].value };
    }
  );
  const reviewed = unsignedHex(psbt);
  return {
    envelope: sys.exportPsbtToJson(psbt, assets),
    readState: () => ({
      assets: { [asset.assetGuid]: asset },
      rawTransactions: {
        [mint.getId()]: {
          txid: mint.getId(),
          hex: mint.toHex(),
          confirmations: 10,
        },
      },
    }),
    acceptBroadcast(raw: string) {
      const tx = bitcoin.Transaction.fromHex(raw);
      const unsigned = tx.clone();
      unsigned.stripWitnesses();
      if (
        tx.version !== 138 ||
        tx.outs[0]?.value !== BigInt(amount) ||
        unsigned.toHex() !== reviewed
      )
        throw new Error('The broadcast must match the reviewed SYSX burn');
      return { result: verifyCompletedWitnesses(tx, prevouts) };
    },
  };
}

// Read-only scenario data is supplied by a journey, never by the extension.
// Exact origin, account and transaction allowlists still apply to every read.
export type UtxoFixtureReadState = {
  assets?: Record<string, unknown>;
  balance?: string;
  estimateFee?: string;
  omitUnconfirmedBalance?: boolean;
  rawTransactions?: Record<string, unknown>;
  transactions?: unknown[];
  unconfirmedBalance?: string;
  unconfirmedTxs?: number;
  utxos?: unknown[];
};
export const importFixturePsbt = (value: any) =>
  sys.importPsbtFromJson(value, network).psbt;
export const exportFixturePsbt = (value: any) => sys.exportPsbtToJson(value);

function unsignedHex(psbt: any): string {
  const tx = new bitcoin.Transaction();
  tx.version = psbt.version;
  tx.locktime = psbt.locktime;
  psbt.txInputs.forEach((input: any) =>
    tx.addInput(input.hash, input.index, input.sequence)
  );
  psbt.txOutputs.forEach((output: any) =>
    tx.addOutput(output.script, output.value)
  );
  return tx.toHex();
}

function witnessItems(bytes: Uint8Array): Buffer[] {
  const b = Buffer.from(bytes);
  let offset = 0;
  const small = () => {
    if (offset >= b.length || b[offset] >= 253)
      throw new Error('Unexpected fixture witness');
    return b[offset++];
  };
  const count = small(),
    items = [];
  for (let i = 0; i < count; i++) {
    const size = small();
    if (offset + size > b.length) throw new Error('Truncated fixture witness');
    items.push(b.subarray(offset, (offset += size)));
  }
  if (offset !== b.length) throw new Error('Trailing fixture witness');
  return items;
}

export function verifyFixtureSignature(
  fixture: UtxoFixture,
  value: any,
  mixed: boolean
) {
  const psbt = importFixturePsbt(value),
    expected = importFixturePsbt(mixed ? fixture.mixed : fixture.single);
  if (unsignedHex(psbt) !== unsignedHex(expected))
    throw new Error('Pali changed the unsigned transaction');
  const input = psbt.data.inputs[0];
  if (input.finalScriptSig?.length)
    throw new Error('Unexpected native user scriptSig');
  if (!input.finalScriptWitness)
    throw new Error('Pali did not finalize its input');
  const items = witnessItems(input.finalScriptWitness);
  if (items.length !== 2) throw new Error('Unexpected user witness item count');
  const [encoded, pubkey] = items;
  if (!encoded || !pubkey) throw new Error('Missing user signature');
  const decoded = bitcoin.script.signature.decode(encoded);
  if (decoded.hashType !== bitcoin.Transaction.SIGHASH_ALL)
    throw new Error('Unexpected sighash');
  const script = bitcoin.payments.p2pkh({ pubkey, network }).output!;
  const tx = bitcoin.Transaction.fromHex(unsignedHex(psbt));
  const digest = tx.hashForWitnessV0(
    0,
    script,
    BigInt(100000),
    decoded.hashType
  );
  if (!ecc.verify(digest, pubkey, decoded.signature))
    throw new Error('Invalid user witness');
  if (
    bitcoin.payments.p2wpkh({ pubkey, network }).address !== fixture.userAddress
  )
    throw new Error('Wrong user witness');
  if (mixed) {
    const external = psbt.data.inputs[1];
    if (
      external.finalScriptSig ||
      external.finalScriptWitness ||
      external.partialSig?.length ||
      external.tapKeySig ||
      external.tapScriptSig?.length
    ) {
      throw new Error('Pali signed the sponsor input');
    }
    const derivations = external.bip32Derivation;
    const expectedDerivations = expected.data.inputs[1].bip32Derivation;
    if (
      !expectedDerivations?.length ||
      !derivations ||
      derivations.length !== expectedDerivations.length ||
      derivations.some((entry: any, index: number) => {
        const original = expectedDerivations[index];
        return (
          entry.path !== original.path ||
          !Buffer.from(entry.masterFingerprint).equals(
            Buffer.from(original.masterFingerprint)
          ) ||
          !Buffer.from(entry.pubkey).equals(Buffer.from(original.pubkey))
        );
      })
    ) {
      throw new Error('Pali changed the sponsor derivation metadata');
    }
  }
  return psbt;
}

export function verifyCompletedFixture(
  fixture: UtxoFixture,
  psbt: any,
  expected: 'single' | 'mixed'
) {
  const prevouts = [{ address: fixture.userAddress, value: BigInt(100000) }];
  if (expected === 'mixed')
    prevouts.push({ address: fixture.sponsorAddress, value: BigInt(100000) });
  return verifyCompletedWitnesses(psbt.extractTransaction(), prevouts);
}

function verifyCompletedWitnesses(
  tx: any,
  prevouts: { address: string; value: bigint }[]
) {
  if (tx.ins.length !== prevouts.length)
    throw new Error('Unexpected synthetic inputs');
  tx.ins.forEach((input: any, index: number) => {
    if (input.script.length !== 0)
      throw new Error('Unexpected completed native scriptSig');
    if (input.witness.length !== 2)
      throw new Error('Missing completed witness');
    const [encoded, pubkey] = input.witness,
      signature = bitcoin.script.signature.decode(encoded);
    const address = bitcoin.payments.p2wpkh({ pubkey, network }).address;
    if (
      address !== prevouts[index].address ||
      signature.hashType !== 1 ||
      !ecc.verify(
        tx.hashForWitnessV0(
          index,
          bitcoin.payments.p2pkh({ pubkey, network }).output!,
          prevouts[index].value,
          1
        ),
        pubkey,
        signature.signature
      )
    ) {
      throw new Error('Invalid completed fixture witness');
    }
  });
  return tx.getId();
}

export function utxoFixtureStatus() {
  return {
    blockbook: { coin: 'Syscoin Testnet', inSync: true, bestHeight: 1 },
    backend: {
      chain: 'test',
      blocks: 1,
      p2mr: {
        genesisHash: genesis,
        nextBlockHeight: 2,
        preparationActive: false,
      },
    },
  };
}

export function fixtureRead(
  fixture: UtxoFixture,
  requestUrl: string,
  method: string,
  state: UtxoFixtureReadState = {}
): unknown | undefined {
  const url = new URL(requestUrl);
  if (method !== 'GET' || !BACKENDS.has(url.origin)) return undefined;
  const ownIdentifier = (prefix: string) => {
    if (!url.pathname.startsWith(prefix)) return false;
    const value = decodeURIComponent(url.pathname.slice(prefix.length));
    return value === fixture.userXpub || value === fixture.userAddress;
  };
  if (url.pathname === '/api/v2' || url.pathname === '/api/v2/')
    return utxoFixtureStatus();
  if (url.pathname === '/api/v2/block-index/0') return { blockHash: genesis };
  const assetGuid = url.pathname.match(/^\/api\/v2\/asset\/(\d+)$/)?.[1];
  if (assetGuid && state.assets?.[assetGuid])
    return { asset: state.assets[assetGuid] };
  if (ownIdentifier('/api/v2/xpub/') || ownIdentifier('/api/v2/address/'))
    return {
      address: decodeURIComponent(url.pathname.split('/').pop()!),
      balance: state.balance ?? fixture.nativeBalanceSatoshis,
      ...(state.omitUnconfirmedBalance &&
      url.searchParams.get('details') === 'basic'
        ? {}
        : { unconfirmedBalance: state.unconfirmedBalance ?? '0' }),
      totalReceived: state.balance ?? fixture.nativeBalanceSatoshis,
      totalSent: '0',
      txs: state.transactions?.length ?? 0,
      unconfirmedTxs: state.unconfirmedTxs ?? 0,
      ...(url.searchParams.get('details')?.startsWith('txs')
        ? { transactions: state.transactions ?? [] }
        : {}),
      usedTokens: 1,
      tokens: [
        {
          type: 'XPUBAddress',
          name: fixture.userAddress,
          path: UTXO_FIXTURE_PATH,
          balance: state.balance ?? fixture.nativeBalanceSatoshis,
          totalReceived: state.balance ?? fixture.nativeBalanceSatoshis,
          totalSent: '0',
          transfers: 0,
        },
      ],
    };
  if (ownIdentifier('/api/v2/utxo/'))
    return (
      state.utxos ?? [
        {
          txid: fixture.parentTxs[0].getId(),
          vout: 0,
          value: fixture.nativeBalanceSatoshis,
          height: 1,
          confirmations: 1,
          address: fixture.userAddress,
          path: UTXO_FIXTURE_PATH,
        },
      ]
    );
  const transactionId = url.pathname.match(
    /^\/api\/v2\/tx\/([a-f0-9]{64})$/i
  )?.[1];
  if (
    transactionId &&
    Object.prototype.hasOwnProperty.call(
      state.rawTransactions ?? {},
      transactionId
    )
  )
    return state.rawTransactions![transactionId];
  const tx = fixture.parentTxs.find(
    (row) => url.pathname === '/api/v2/tx/' + row.getId()
  );
  if (tx)
    return {
      txid: tx.getId(),
      hex: tx.toHex(),
      confirmations: 1,
      vin: [],
      vout: [],
    };
  if (/^\/api\/v2\/estimatefee\/\d+$/.test(url.pathname))
    return { result: state.estimateFee ?? '0.00001' };
  if (url.pathname === '/api/v2/tickers') return { ts: 1, rates: { usd: 1 } };
  return undefined;
}

const DAPP = `<!doctype html><title>Offline Pali UTXO fixture</title><h1>Offline Pali UTXO fixture</h1><script>
window.__paliConformance={requests:[]};
window.__paliConformanceProvider={request:async args=>{
 const row={id:window.__paliConformance.requests.length,method:args.method,params:args.params,started:Date.now()};
 window.__paliConformance.requests.push(row);
 try{return row.result=await window[${JSON.stringify(
   expectedProviderIdentity(process.env).sysProviderKey
 )}].request(args);}catch(e){row.error={code:e.code,message:String(e.message)};throw e;}
 finally{row.settled=true;row.durationMs=Date.now()-row.started;}
}};</script>`;

// This server never forwards traffic: it also acts as the launch-time deny proxy.
export async function startUtxoFixtureServer(
  options: {
    readJson?: (url: URL) => unknown;
  } = {}
) {
  const blocked: string[] = [];
  let origin = '';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', origin || 'http://127.0.0.1');
    const json = req.method === 'GET' ? options.readJson?.(url) : undefined;
    if (json !== undefined) {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(json));
    } else if (
      req.method === 'GET' &&
      (req.url === '/' || req.url === origin + '/')
    ) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(DAPP);
    } else {
      blocked.push(req.method || 'unknown');
      res.writeHead(403);
      res.end('Offline fixture only');
    }
  });
  server.on('connect', (_req, socket) => {
    blocked.push('CONNECT');
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // A denied client may reset before or after receiving the 403 response.
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE')
        server.emit('error', error);
      socket.destroy();
    });
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing fixture port');
  origin = 'http://127.0.0.1:' + address.port;
  return {
    url: origin,
    blocked,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

// Worker fetches bypass page routes. Register the fixture before selecting it
// so wallet authority checks can still verify the exact backend and chain.
export async function registerUtxoFixture(page: Page, url: string) {
  const testnet = getSyscoinUTXOTestnetNetwork();
  await page.evaluate(
    async ({ endpoint, registration }) => {
      const call = async (method: string, params: unknown[]) => {
        const result = await chrome.runtime.sendMessage({
          type: 'CONTROLLER_ACTION',
          data: { methods: ['wallet', method], params },
        });
        if (result?.error) throw new Error(String(result.error));
        return result;
      };
      const local = await call('editCustomRpc', [endpoint, registration]);
      await call('setActiveNetwork', [local, true]);
    },
    {
      endpoint: { ...testnet, url },
      registration: networkRegistrationFingerprint(testnet),
    }
  );
}

export async function installUtxoFixtureRoutes(
  context: BrowserContext,
  fixture: UtxoFixture,
  localOrigin: string,
  options: {
    // Test-only opt-in. The callback must validate the synthetic raw transaction
    // before returning a local receipt; this route never forwards broadcasts.
    onSyntheticBroadcast?: (raw: string) => { result: string };
    readState?: () => UtxoFixtureReadState;
  } = {}
) {
  const deniedWrites: string[] = [],
    reads: string[] = [],
    deniedUnknown: string[] = [],
    syntheticBroadcasts: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      return route.continue();
    if (
      url.origin === localOrigin &&
      request.method() === 'GET' &&
      url.pathname === '/'
    )
      return route.continue();
    let rpc: any;
    try {
      rpc = request.postDataJSON();
    } catch {
      /* REST or plain text. */
    }
    const calls = Array.isArray(rpc) ? rpc : [rpc];
    if (
      options.onSyntheticBroadcast &&
      BACKENDS.has(url.origin) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/api/v2/sendtx/' &&
      request.method() === 'POST'
    ) {
      try {
        const raw = request.postData() || '';
        if (raw.length > 32768 || !/^(?:[0-9a-f]{2})+$/i.test(raw))
          throw new Error('Malformed synthetic broadcast body');
        const receipt = options.onSyntheticBroadcast(raw);
        syntheticBroadcasts.push(receipt.result);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify(receipt),
        });
      } catch {
        deniedWrites.push(url.pathname);
        deniedUnknown.push(request.method() + ' ' + url.origin + url.pathname);
        return route.abort('blockedbyclient');
      }
    }
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method()) ||
      /\/sendtx(?:\/|$)/i.test(url.pathname) ||
      calls.some((row) =>
        /^(?:eth_send|sendrawtransaction|sys_signAndSend|wallet_sendCalls)/i.test(
          row?.method || ''
        )
      )
    )
      deniedWrites.push(url.pathname);
    const state = options.readState?.() ?? {};
    const body = fixtureRead(fixture, request.url(), request.method(), state);
    if (body === undefined) {
      deniedUnknown.push(request.method() + ' ' + url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    reads.push(url.pathname);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    });
  });
  return { deniedWrites, reads, deniedUnknown, syntheticBroadcasts };
}
