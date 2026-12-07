import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPrivateReceipt} from './payment-receipt.mjs';
const beneficiary='0x'+'96'.repeat(20),other='0x'+'22'.repeat(20),third='0x'+'33'.repeat(20),root='0x'+'01'.repeat(32),next='0x'+'45'.repeat(32),id='0x'+'ab'.repeat(32);
for(const [sender,recipient] of [[other,beneficiary],[beneficiary,other],[other,other],[beneficiary,beneficiary],[other,third]]){
 for(const success of [true,false])test('capped tip and balanced roles '+sender+' '+recipient+' '+success,()=>{
   const tx={sender,recipient,tip:100n,maxFee:9n,value:3n},receipt={transaction_id:id,parent:root,root:next,height:1,action_success:success,execution_gas:'3',state_gas:'2',fee_burned:'5',tip:'4'};
   const before={height:0,root,base_fee:'1',nonce:0,balance:'100'}, destination={balance:'100'};
   const ledger=new Map([[sender,100n],[recipient,100n],[beneficiary,100n]]);
   for(const [address,amount] of [[sender,-9n],[beneficiary,4n],...(success?[[sender,-3n],[recipient,3n]]:[])])ledger.set(address,ledger.get(address)+amount);
   const after={height:1,root:next,nonce:1,commitment:next,balance:String(ledger.get(sender))},destAfter={height:1,root:next,balance:String(ledger.get(recipient))};
   const args={tx,receipt,stored:{...receipt},before,destination,after,destAfter,id,next};
   assert.equal(checkPrivateReceipt(args).fee,'9');
   assert.equal(checkPrivateReceipt({...args,after:{height:2,root},destAfter:{height:3,root}}).root,next);
   assert.throws(()=>checkPrivateReceipt({...args,stored:{...receipt,tip:'5'}}));
   assert.throws(()=>checkPrivateReceipt({...args,after:{...after,root}}));
 });
}
