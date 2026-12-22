import { TypedDataEncoder } from 'ethers';

export function bridgeLogin(origin:string,sender:string,chainId:number){
  return [new URL(origin).host+' wants you to sign in with your Ethereum account:',sender,'','Sync history.','',
    'URI: '+origin,'Version: 1','Chain ID: '+chainId,'Nonce: ABCDEFGH1234','Issued At: '+new Date().toISOString()].join('\n');
}

export function bridgeRecipient(origin:string,sender:string,chainId:number,genesis:string){
  return TypedDataEncoder.getPayload({name:'zkSYS Bridge',version:'1',chainId},
    {BridgeRecipient:[
      {name:'origin',type:'string'}, {name:'sourceChainId',type:'uint256'},
      {name:'sourceAccount',type:'address'},{name:'destinationChainId',type:'uint256'},
      {name:'destinationGenesis',type:'bytes32'},{name:'recipient',type:'address'},
      {name:'challenge',type:'bytes32'}, {name:'expiresAt',type:'uint64'}
    ]},
    {origin,sourceChainId:chainId===5700?11155111:1,sourceAccount:'0x'+'12'.repeat(20),
      destinationChainId:chainId,destinationGenesis:genesis,recipient:sender,
      challenge:'0x'+'42'.repeat(32),expiresAt:Math.floor(Date.now()/1000)+180});
}
