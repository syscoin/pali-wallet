import { Buffer } from 'buffer';
import { Transaction, address as btcAddress, payments } from 'bitcoinjs-lib';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { getUtxoNetwork } from '../src/core/utxoNetworks.ts';
import type { NativeCustodyAuthority } from '../src/custody/authority.ts';
import type { KeyringRuntime } from '../src/custody/keyringRuntime.ts';

type Phase = 'first' | 'restart';
type Open = (fetch: typeof globalThis.fetch) => { owner: NativeCustodyAuthority; runtime(): KeyringRuntime };
export const PUBLIC_PAYMENT_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// Public SLIP-27 account 0, canonical SYS, anchor 21…21:0, change 1, nonce 34…34.
// Only the 33rd transaction's marked output belongs to this phrase.
const ownedScript = '522064d1bb7cc41fd1b4f578c5249e1c9b3fd019d1049547366ac9a411b99fa095ff';
const marker = Buffer.from('6a185053523101000000' + '34'.repeat(16), 'hex');
const check = () => {};
function requireCase(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error('Payment history restart: ' + message);
}

export async function qualifyPaymentHistoryRestart(phase: Phase, open: Open, progress: (stage: string) => void = check) {
  const network = getUtxoNetwork('syscoin'), tip = '22'.repeat(32);
  const recipient = payments.p2wpkh({ hash: Buffer.alloc(20, 7), network: network.addressNetwork }).address!;
  const recipientScript = btcAddress.toOutputScript(recipient, network.addressNetwork);
  const history = Array.from({ length: 33 }, (_, n) => {
    const tx = new Transaction();
    tx.version = 2;
    tx.addInput(Buffer.alloc(32, n + 1), 0);
    tx.addOutput(recipientScript, 1000n);
    if (n === 32) {
      tx.addOutput(Buffer.from(ownedScript, 'hex'), 85000n);
      tx.addOutput(marker, 0n);
    }
    return tx;
  });
  const parent = history[32]!, successor = btcAddress.fromOutputScript(parent.outs[1]!.script, network.addressNetwork);
  const byId = new Map(history.map(tx => [tx.getId(), tx]));
  const first32 = new Set(history.slice(0, 32).map(tx => tx.getId()));
  const readEarlier = new Set<string>();
  let descriptor = '', ordinary: Transaction | undefined, ordinaryAddress = '', submitted: Transaction | undefined;
  let readLast = 0;
  const confirmations = 2;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), [, , , method, arg = ''] = url.pathname.split('/'), id = decodeURIComponent(arg);
    let body: unknown;
    if (url.pathname === '/api/v2/') body = {blockbook:{coin:network.blockbookCoin,network:network.symbol,decimals:8,
      initialSync:false,inSync:true,inSyncMempool:true,bestHeight:123},backend:{chain:network.backendChain,blocks:123,bestBlockHash:tip,
      p2mr:{genesisHash:network.genesisHash,nextBlockHeight:124,preparationActive:true,shrincsPaymentActive:true,paymentSignatureSuite:'shrincs-sha256-v1'}}};
    else if (method === 'block-index') body = {blockHash:id === '0' ? network.genesisHash : tip};
    else if ((method === 'xpub' || method === 'address') && url.searchParams.get('details') === 'txids') {
      const txids = id === descriptor ? history.map(tx => tx.getId()) : id === successor ? [parent.getId()] : [];
      body = {address:id,balance:id === descriptor ? '120000' : '0',unconfirmedBalance:'0',page:1,totalPages:1,txids,txs:txids.length,unconfirmedTxs:0};
    } else if (method === 'xpub') body = {address:id,tokens:id === descriptor ? [{path:'p2mr/0/0',name:ordinaryAddress,transfers:1}] : []};
    else if (method === 'utxo') body = id === descriptor && ordinary ? [{txid:ordinary.getId(),vout:0,value:'120000',address:ordinaryAddress,path:'p2mr/0/0',height:122,confirmations}]
      : id === successor ? [{txid:parent.getId(),vout:1,value:'85000',address:successor,height:122,confirmations}] : [];
    else if (method === 'estimatefee') body = {result:'0.00001000'};
    else if (method === 'tx') {
      const tx = byId.get(id) ?? (ordinary?.getId() === id ? ordinary : undefined);
      requireCase(tx,'unrecognized parent');
      if (first32.has(id)) readEarlier.add(id);
      if (id === parent.getId()) readLast++;
      body = {txid:id,hex:tx.toHex(),confirmations,blockHeight:122,blockHash:tip};
    } else if (method === 'sendtx' && init?.method === 'POST') {
      submitted = Transaction.fromHex(String(init.body));
      body = {result:submitted.getId()};
    } else throw Error('Unexpected synthetic route: ' + method);
    const json = JSON.stringify(body), bytes = Buffer.from(json);
    let consumed = false;
    return {ok:true,status:200,url:url.href,redirected:false,headers:new Headers({'content-type':'application/json','content-length':String(bytes.length)}),
      text:async()=>json,json:async()=>body,body:{getReader:()=>({async read(){
        if (consumed) return {done:true}; consumed=true; return {done:false,value:bytes};
      },cancel:check,releaseLock:check}),cancel:check}} as unknown as Response;
  };
  const host = open(fetcher), { owner } = host;
  progress('open'); await owner.initialize();
  if (phase === 'first') {
    progress('restore'); await owner.importPhrase(PUBLIC_PAYMENT_PHRASE);
    await owner.selectNetwork(network.id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, check);
    const id = owner.getCatalogue()!.active.accountId;
    progress('activate'); await owner.manageAccounts({kind:'refresh-payment',id}, owner.getSnapshot().revision, owner.getCatalogue()!.revision);
  } else { progress('unlock'); await owner.unlock(); }
  const accountId = owner.getCatalogue()!.active.accountId;
  const account = (await host.runtime().openConnectionHost()).context().accounts.find(a => a.id === accountId)!;
  descriptor = account.xpub!;
  const window = parsePaymentWindow(descriptor,network.genesisHash,network.addressNetwork.bech32);
  ordinaryAddress = window.receive[0]!.address;
  // The ordinary funded transaction is also item 1 in the account history.
  ordinary = history[0]!;
  byId.delete(ordinary.getId()); first32.delete(ordinary.getId());
  ordinary.outs[0] = {script:btcAddress.toOutputScript(ordinaryAddress,network.addressNetwork),value:120000n};
  byId.set(ordinary.getId(),ordinary); first32.add(ordinary.getId());
  const send = await host.runtime().openUtxoSend!(check);
  const request = {amount:'',recipient,max:true};
  progress('quote');
  if (phase === 'first') {
    let error: unknown;
    try { await send.prepare(request); } catch (cause) { error = cause; }
    const failure = error as {code?:string} | undefined;
    requireCase(failure?.code === 'PAYMENT_HISTORY_PENDING', 'first MAX did not report pending');
    requireCase(readEarlier.size === 32 && readLast === 0 && !submitted, 'first bounded pass');
    return {phase, earlier:readEarlier.size, last:readLast, pending:true};
  }
  const review = await send.prepare(request);
  requireCase(review.outputs.length === 1 && review.outputs[0]?.address === recipient, 'review recipient');
  const quotedAmount = BigInt(review.outputs[0]!.amountSatoshis), fee = BigInt(review.feeSatoshis);
  requireCase(quotedAmount + fee === 205000n && fee > 0n, 'MAX must include both outputs and exact fee');
  progress('sign'); await send.confirm(review, {method:'device'});
  const signed = submitted as Transaction | undefined;
  requireCase(signed && signed.ins.length === 2 && signed.outs.length === 1 && signed.outs[0]!.value === quotedAmount, 'submitted sweep differs from review');
  const outpoints = signed.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index);
  requireCase(outpoints.includes(ordinary.getId() + ':0') && outpoints.includes(parent.getId() + ':1'), 'funding inputs');
  const signatureBytes = signed.ins.map(i => i.witness[0]!.length);
  requireCase(signatureBytes.every(n => n === 5777), 'restored signatures must be stateless');
  requireCase(readLast > 0 && readEarlier.size === 1, 'cold resume re-read nonfunding history');
  return {phase, earlier:readEarlier.size,last:readLast,recipientUnits:String(quotedAmount),feeUnits:String(fee),inputUnits:'205000',signatureBytes};
}
