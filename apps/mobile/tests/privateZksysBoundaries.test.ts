import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,createHmac,webcrypto} from 'node:crypto';
import {localPaymentLock, PendingPayments, privateReceiptJournal} from '../../../source/wallet/privateReceiptJournal.ts';
import {pairPrivateProfile} from '../../../source/wallet/privateZksysProfile.ts';
const hex=(n:string)=>'0x'+n.repeat(32);
test('two wallet windows preserve both IDs and distinguish the same ID on another genesis',async()=>{
 const disk=new Map<string,string>();
 const window=()=>privateReceiptJournal(async()=>[...disk.keys()],async (k,v)=>{await Promise.resolve();disk.set(k,v);},async k=>disk.get(k)??null,localPaymentLock());
 const a=window(),b=window(),first={genesis:hex('aa'),id:hex('11')},second={genesis:hex('aa'),id:hex('22')},other={genesis:hex('bb'),id:hex('11')};
 await Promise.all([a.signed(first),b.signed(second),b.signed(other)]);
 assert.deepEqual(await window().list(),[first,second,other]);await a.signed(first);assert.equal(disk.size,3);
});
const sender='0x'+'44'.repeat(20),key='11'.repeat(32),manifest={balance:'100',chain_id:31337,guest_sha256:hex('33'),native_sha256:hex('55'),network_salt:hex('66'),profile:'shrincs-private-v1',sender};
const genesis='0x'+createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
type PairAccount=Parameters<typeof pairPrivateProfile>[1];
function pair(fetcher:typeof fetch){return pairPrivateProfile({crypto:webcrypto as unknown as Crypto,run:async()=>{throw Error('Unexpected signing');},current(){},fetch:fetcher},{sender} as PairAccount,JSON.stringify(manifest),'80',key);}
test('port 80 uses the canonical numeric loopback and accepts its paired authentication',async()=>{
 const client=pair(async(url,init)=>{
   assert.equal(url,'http://127.0.0.1/');const header=new Headers(init?.headers);
   const req=JSON.parse(String(init?.body));const result=req.method==='zks_getPrivatePaymentProfile'?{...manifest,genesis_hash:genesis}:null;
   const body=JSON.stringify({id:1,jsonrpc:'2.0',result});
   const tag=createHmac('sha256',Buffer.from(key,'hex')).update('response\n'+header.get('X-Zks-Nonce')+'\n'+body).digest('hex');
   const r=new Response(body,{headers:{'x-zks-auth':tag}});Object.defineProperty(r,'url',{value:'http://127.0.0.1/'});return r;
 });
 assert.match(await client.lookup(hex('12')),/no receipt/);
});
test('reserved addresses fail before authentication, review or signing',async()=>{
 const client=pair(async()=>{assert.fail('Reserved recipient must not reach the node.');});
 for (const suffix of ['0000','0001','0102','ffff'])await assert.rejects(client.review('0x'+'00'.repeat(18)+suffix,'1'),/recipient/);
});
test('oversize streaming reply is canceled before parsing or buffering to completion',async()=>{
 let canceled=false,pulls=0;
 const client=pair(async()=>new Response(new ReadableStream({pull(c){pulls++;c.enqueue(new Uint8Array(32768));},cancel(){canceled=true;}})));
 await assert.rejects(client.lookup(hex('12')),/size|limit/i);assert.ok(canceled);assert.ok(pulls<8);
});

test('hiding the wallet retires the fresh host while its birth opening is pending', async () => {
  const {unlockPrivateProfile}=await import('../../../source/wallet/privateZksysProfile.ts');
  const lifetime=new AbortController();
  let started!:()=>void,finish!:(v:{publicKey:string;salt:string;nextSignatureBytes:number})=>void,closed=false;
  const pending=new Promise<void>(r=>{started=r});
  const host={backup:'',frameOwner:async()=>{throw Error('Unexpected native frame owner')},reserveFrame:async()=>{throw Error('Unexpected native reservation')},close(){closed=true},owner:()=>{started();return new Promise<{publicKey:string;salt:string;nextSignatureBytes:number}>(r=>{finish=r})},reserve:async()=>null,sign:async()=>''};
  const creation=unlockPrivateProfile({crypto:webcrypto as unknown as Crypto,fetch,run:async()=>{throw Error()},signal:lifetime.signal,current(){if(lifetime.signal.aborted)throw Error('locked')},createFresh:async()=>host},'development-password','');
  await pending;lifetime.abort();assert.equal(closed,true);
  finish({nextSignatureBytes:548,publicKey:'0x'+'12'.repeat(48),salt:'0x'+'34'.repeat(32)});
  await assert.rejects(creation,/locked/);
});

test('retained P2MR survives owned inactive authentication and always retires on background',async()=>{
 const {retireFreshHostOnState}=await import('../src/crypto/freshNativeReply.ts');
 for(const [state,prompt,retire] of [['inactive',true,false],['inactive',false,true],['active',false,false],['background',true,true],['background',false,true]] as const)
   assert.equal(retireFreshHostOnState(state,()=>prompt),retire);
});

test('concurrent wallet approval, restart, explicit replacement and late original receipt', async()=>{
 const disk=new Map<string,string>();
 const sharedLock=localPaymentLock();
 const window=()=>privateReceiptJournal(async()=>[...disk.keys()],async(k,v)=>{disk.set(k,v);},async k=>disk.get(k)??null,sharedLock);
 const a=window(),b=window(), expected={guestSha256:hex('ab'),sender,recipient:sender,rotation:1,feeLimit:'50000',successor:hex('cd')};
 const first={genesis,id:hex('11'),expected},second={genesis,id:hex('22'),expected};
 const race=await Promise.allSettled([a.coordinate(genesis,expected,[],()=>a.signed(first)),b.coordinate(genesis,expected,[],()=>b.signed(second))]);
 assert.equal(race[0].status,'fulfilled');assert.ok(race[1].status==='rejected' && race[1].reason instanceof PendingPayments);
 const restored=window();assert.deepEqual(await restored.list(),[first]);
 await restored.coordinate(genesis,expected,[first.id],()=>restored.signed(second));
 await restored.settled(first);
 assert.deepEqual(await window().list(),[{...first,sealed:true},second]);
 await assert.rejects(a.coordinate(genesis,expected,[first.id],async()=>assert.fail()),PendingPayments);
 await restored.signed(first);assert.equal((await restored.list())[0]?.sealed,true);
});

test('a receive address requires a complete descriptor for the selected account profile', async () => {
  const { privateFrameGenesis } = await import(
    '../../../source/wallet/privateNativeFrameProfile.ts'
  );
  const { usesOrdinaryNode } = await import(
    '../../../source/wallet/ordinaryZksysProfile.ts'
  );
  const { usesPrivateWalletManifest } = await import(
    '../../../source/wallet/privateZksysProfile.ts'
  );
  const native = {
    schema: 'private-native-frame-v1',
    chainId: '0x7a69',
    genesisBlockHash: hex('ab'),
  };
  assert.equal(privateFrameGenesis(JSON.stringify(native)), hex('ab'));
  for (const text of [
    '{',
    '{}',
    JSON.stringify(manifest),
    JSON.stringify({ ...native, chainId: '0x1' }),
    JSON.stringify({ ...native, genesisBlockHash: hex('00') }),
    JSON.stringify({ ...native, genesisBlockHash: '0x3' }),
  ]) {
    assert.equal(privateFrameGenesis(text), undefined);
  }
  assert.equal(
    usesOrdinaryNode(JSON.stringify({ schema: 'ordinary-private-v1' })),
    false
  );
  assert.equal(
    usesPrivateWalletManifest(JSON.stringify(manifest), sender),
    true
  );
  assert.equal(
    usesPrivateWalletManifest(JSON.stringify(manifest), '0x' + '55'.repeat(20)),
    false
  );
  assert.equal(
    usesPrivateWalletManifest(JSON.stringify(native), sender),
    false
  );
});
