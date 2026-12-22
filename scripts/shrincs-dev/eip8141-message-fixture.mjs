import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AbiCoder, sha256, keccak256, toUtf8Bytes, hashMessage, id, getBytes, concat, toBeHex } from 'ethers';

import { createFixtureSigner } from './development-signer.mjs';

// Server's read-only contract test checks this reference output against
// the compiled Yul account, including the address and current rotation.
const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
const key = async label=>createFixtureSigner(wasm,createHash('sha384').update('offline-message-test/'+label).digest(),false,'zksys');
const payment=await key('payment'), msg=await key('message');
const epoch=7, chain=5757, proxy='0x5555555555555555555555555555555555555555';
const coder=AbiCoder.defaultAbiCoder();
const tag=sha256(toUtf8Bytes('Syscoin/Frame/SHRINCS/AccountKey/v1'));
const root=sha256(concat([tag,tag,toBeHex(chain,32),toBeHex(epoch,8),sha256(msg.publicKey),sha256(payment.publicKey)]));
const digest=hashMessage('Syscoin offline account conformance');
const inner=keccak256(coder.encode(['bytes32','uint256','address','uint64','bytes32'],[id('Syscoin/Frame/SHRINCS/Message/v1'),chain,proxy,epoch,digest]));
const signature=msg.sign(getBytes(inner));
const proof=concat([sha256(payment.publicKey),msg.publicKey,signature]);
console.log(coder.encode(['bytes32','bytes32','bytes'],[root,digest,proof]));
