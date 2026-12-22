import assert from 'node:assert/strict';
import { readShrincsOwnerReleaseProfile } from '@sidhujag/sysweb3-sentry/p2mr';
import { DERIVED_OWNER_RECORD } from './coreOwnerBackup.ts';
import { utils } from 'syscoinjs-lib';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { signVerifiedPsbt } from '../../../source/wallet/psbtApprovals.ts';
import { assertUtxoSoftwareSpend } from '../../../source/shared/utxoSoftwareCustody.ts';
import {
  buildSentryRegistration,
  buildSentryRegistrarUpdate,
  boundCollateralP2MRRoot,
  sentryColdKeyCommitment,
  sentryBootstrapOwnerAnchor,
  reviewSentryManagementOperation,
  deriveSentryOwnerKey,
  sentryCollateralRootFromCommitment,
  sentryP2MRRoot,
  sentryP2MRAddress,
  decodeSentryTransaction,
  verifySentryManagementOperation,
  verifySentryGovernanceVote,
  matchesSentryManagementIntent,
} from '@sidhujag/sysweb3-sentry';
import { SharedSentryOperationApprovals } from '../../../source/wallet/sentryOperationApprovals.ts';
import { SharedSentryVoteApprovals } from '../../../source/wallet/sentryVoteApprovals.ts';
import { executeSentryCryptoJob } from '../../../source/wallet/sentryCryptoExecution.ts';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
const spendKey = utils.bitcoinjs.ECPair.fromPrivateKey(Buffer.alloc(32, 12));
const payerScript = utils.bitcoinjs.payments.p2wpkh({
  pubkey: spendKey.publicKey,
}).output;
const script = Buffer.from(payerScript).toString('hex'),
  payout = '0014' + '13'.repeat(20);
const network = SENTRY_NETWORKS.testnet,
  chain = { genesisHash: network.genesisHash, era: 'pq-v4' };
const tx = new utils.bitcoinjs.Transaction();
tx.addInput(
  Buffer.alloc(32),
  0xffffffff,
  0xffffffff,
  Buffer.from('0102', 'hex')
);
tx.addOutput(
  Buffer.from(script, 'hex'),
  BigInt(network.collateralSatoshis) + 1200n
);
const prev = tx.toHex(),
  inputs = [{ txid: tx.getId(), vout: 0 }];
const cold =
  '5220' + sentryP2MRRoot(chain.genesisHash, 'collateral', '45'.repeat(48));
const request = buildSentryRegistration({
  chain,
  inputs,
  outputs: [{ valueSatoshis: network.collateralSatoshis, scriptHex: cold }],
  fundingCollateralKeyCommitment: sentryColdKeyCommitment(chain.genesisHash, '45'.repeat(48)),
  collateralOutpoint: { txid: '00'.repeat(32), vout: 0 },
  service: '127.0.0.1:8369',
  pqOwnerCommitment: '50'.repeat(32),
  pqVotingCommitment: '51'.repeat(32),
  operatorRewardBasisPoints: 0,
  payoutScript: payout,
});
const scope = {
    identity: 'local',
    rootPublicIdentity: 'local',
    network: { url: 'https://fixture.example' },
    assertRequestCurrent() {},
  },
  lifetime = { assertCurrent() {}, signal: new AbortController().signal };
const prior = new utils.bitcoinjs.Transaction();
prior.addInput(
  Buffer.alloc(32),
  0xffffffff,
  0xffffffff,
  Buffer.from('0103', 'hex')
);
prior.addOutput(Buffer.from(script, 'hex'), BigInt(network.collateralSatoshis));
const priorOut = { txid: prior.getId(), vout: 0 };
const transactionsById = new Map([
  [tx.getId(), prev],
  [priorOut.txid, prior.toHex()],
]);
const nodeId = '43'.repeat(32),
  metadata = {};
const active = {chain: 'test', blocks: 102, bestBlockHash: 'ba'.repeat(32),
  p2mr: {genesisHash: chain.genesisHash, nextBlockHeight: 103, preparationActive: true,
    shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1', shrincsOwnerActive: true}};
const shrincsOwnerReleaseProfile = readShrincsOwnerReleaseProfile(5700, active);
const host = {
  captureScope: () => scope,
  async ownerDisclosure(_scope,key,claim,commit) {
    metadata.openings ??= new Map();
    const prior=metadata.openings.get(key);
    if (claim!==true && prior && (prior===true || prior.intent!==claim.intent)) throw new Error('Used bootstrap owner');
    if (commit) metadata.openings.set(key,claim===true?true:prior??{...claim});
    return claim===true?undefined:(prior?.nonce??claim.nonce);
  },
  assertCurrent() {},
  getSettings: async () => ({
    network: 'testnet',
    serviceUrl: 'https://nodes.example',
    maxFeeSatoshis: '2000',
    keys: metadata.keys ?? [],
  }),
  network: () => 'testnet',
  runCrypto: executeSentryCryptoJob,
  captureCollateralAdmission: async () => ({ key: 'a', generation: 0 }),
  readJson: async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/v2/') return {backend: active, blockbook: {inSync: true, bestHeight: active.blocks}};
    if (pathname === '/api/v2/block-index/' + active.blocks) return {blockHash: active.bestBlockHash};
    if (pathname.startsWith('/api/v2/tx/')) {
      const txid = pathname.slice('/api/v2/tx/'.length);
      const hex = transactionsById.get(txid);
      assert.ok(hex, `Missing fixture transaction ${txid}`);
      return { hex };
    }
    return {
      chain,
      node: metadata.node,
      boundCollateralRegistration: true,
      fundedRegistration: true,
      selectedFundingRegistration: true,
      ...(metadata.registration && { registration: metadata.registration }),
      allowOwnerPreparation: true,
    };
  },
  runExclusive: async (work) => work(),
  withSigningMaterial: async (info, work) => {
    assert.equal(info.authentication, 'fixture');
    return work({ seed: 'fixture' });
  },
  ownsCollateral: async () => false,
  hasWalletAuthority: async () => false,
  loadKey: async () => ({ ...metadata.key }),
  reserveCollateral: async (_s, { reservation }) => {
    metadata.reserved = reservation;
  },
};
const wallet = new SharedSentryOperationApprovals(host),
  origin = 'https://node.example';
const id = await wallet.prepare(request, origin, scope, lifetime),
  review = wallet.getApproval(id);
assert.equal(review.fundingOnly, true);
assert.equal(
  review.review.fields.collateralAddress,
  sentryP2MRAddress(cold.slice(4), 'tsys')
);
assert.equal(
  review.review.fields.collateralSatoshis,
  network.collateralSatoshis
);
await assert.rejects(
  wallet.sign({ id, keyId: 'dapp-key', password: 'fixture' })
);
const result = await wallet.sign({ id, keyId: '', password: 'fixture' });
assert.equal(result.transactionHex, request.transactionHex);
assert.equal(result.signedAuthorization, null);
assert.deepEqual(metadata.reserved, {
  txid: decodeSentryTransaction(result.transactionHex).txid,
  vout: 0,
  pendingRegistration: true,
});
wallet.publishFeeAuthorization(id);
const fid = wallet.prepareFeePsbt(result.transactionHex, origin);
assert.equal(
  (await wallet.reviewFeePsbt(fid, result.transactionHex, lifetime)).operation,
  'register'
);
async function signFunding(result, token, parents, protectedInput) {
  const raw = utils.bitcoinjs.Transaction.fromHex(result.transactionHex);
  const psbt = new utils.bitcoinjs.Psbt({
    network: utils.syscoinNetworks.testnet,
  });
  psbt.setVersion(raw.version).setLocktime(raw.locktime);
  const prevouts = raw.ins.map((input) => {
    const txid = Buffer.from(input.hash).reverse().toString('hex');
    const utxo = parents.find((tx) => tx.getId() === txid).outs[input.index];
    psbt.addInput({
      hash: input.hash,
      index: input.index,
      sequence: input.sequence,
      witnessUtxo: utxo,
    });
    return utxo;
  });
  raw.outs.forEach((out) => psbt.addOutput(out));
  const selectedNetwork = {
    chainId: 5700,
    slip44: 1,
    isTestnet: true,
    currency: 'tsys',
    kind: 'syscoin',
    url: 'https://fixture.example',
  };
  const unsignedHex = (tx) =>
    Buffer.from(tx.data.globalMap.unsignedTx.toBuffer()).toString('hex');
  const inputScripts = prevouts.map((o) => o.script);
  assert.throws(
    () =>
      assertUtxoSoftwareSpend(selectedNetwork, [
        ...inputScripts,
        ...raw.outs.map((out) => out.script),
      ]),
    { code: 'UTXO_SOFTWARE_SPEND_UNSUPPORTED' }
  );
  const ports = {
    network: selectedNetwork,
    assertCurrent() {},
    assertSoftwareSpend(inputs, outputs) {
      assert.deepEqual(inputs, inputScripts);
      assert.equal(outputs.length, raw.outs.length - 1);
      assertUtxoSoftwareSpend(selectedNetwork, [
        ...inputs,
        ...outputs.map((o) => o.script),
      ]);
    },
    async assertUnprotected(_resolve, check, authorized) {
      check();
      assert.deepEqual(authorized, protectedInput);
    },
    withSignatureRelease: (work) => work(() => {}),
    fee: {
      verify: (tx, id) => wallet.reviewFeePsbt(id, unsignedHex(tx), lifetime),
      acquire: (tx, id) => wallet.beginFeeSigning(id, unsignedHex(tx)),
    },
    sdk: {
      async signPSBT({ psbt: envelope }) {
        const signed = PsbtUtils.fromPali(envelope, selectedNetwork);
        signed.signAllInputs(spendKey);
        assert.ok(
          signed.validateSignaturesOfAllInputs((pubkey, digest, sig) =>
            utils.bitcoinjs.ECPair.fromPublicKey(Buffer.from(pubkey)).verify(
              Buffer.from(digest),
              Buffer.from(sig)
            )
          )
        );
        signed.finalizeAllInputs();
        return PsbtUtils.toPali(signed);
      },
    },
  };
  const sumValues = (outs) => outs.reduce((sum, out) => sum + out.value, 0n);
  const feeSatoshis = (sumValues(prevouts) - sumValues(raw.outs)).toString();
  const signing = {
    assertCurrent() {},
    feeAuthorization: token,
    psbt: PsbtUtils.toPali(psbt),
    read: undefined,
    review: null,
    signal: lifetime.signal,
    verified: { psbt, summary: { feeSatoshis, inputScripts } },
  };
  const wrongAmount = {
    ...ports,
    fee: {
      ...ports.fee,
      async verify(tx, id) {
        const review = await ports.fee.verify(tx, id);
        return {
          ...review,
          collateralOutput: { ...review.collateralOutput, valueSatoshis: '1' },
        };
      },
    },
  };
  await assert.rejects(
    signVerifiedPsbt(wrongAmount, signing),
    /collateral output differs/
  );
  const signed = await signVerifiedPsbt(ports, signing);
  const transaction = PsbtUtils.fromPali(
    signed,
    selectedNetwork
  ).extractTransaction();
  assert.equal(transaction.getId(), raw.getId());
  assert.ok(transaction.ins.every((i) => i.witness.length === 2));
}

await signFunding(result, fid, [tx], undefined);
const master =
  Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('') +
  Buffer.from(chain.genesisHash, 'hex').reverse().toString('hex');
const restoredMaster=await executeSentryCryptoJob(
  {type:'importOwnerMaster',scheme:'shrincs-sha256',secretKey:DERIVED_OWNER_RECORD,genesisHash:chain.genesisHash},()=>{}
);
assert.equal(restoredMaster.initialOwnerOpened,true);
metadata.key = { ...await deriveSentryOwnerKey(master), secretKey: master, ownerMaster: true };
const summary = {
  role: metadata.key.role,
  scheme: metadata.key.scheme,
  publicKey: metadata.key.publicKey,
  ownerMaster: true,
};
metadata.keys = [
  { ...summary, id: 'master', network: 'testnet', label: 'My owner' },
];

// A remote operator sends only the public collateral descriptor in its draft.
const bootstrapRoot = sentryP2MRRoot(chain.genesisHash, 'owner', metadata.key.publicKey);
const coldKeyCommitment = sentryColdKeyCommitment(chain.genesisHash, '75'.repeat(48));
const external = prior.clone();
external.outs[0].script = Buffer.from('5220' + boundCollateralP2MRRoot(chain.genesisHash, coldKeyCommitment, bootstrapRoot), 'hex');
const externalOut = {txid: external.getId(), vout: 0};
transactionsById.set(externalOut.txid, external.toHex());
metadata.registration = {collateralTransactionHex:external.toHex(),collateralVout:0,requiredCollateralSatoshis:network.collateralSatoshis};
const externalRequest = buildSentryRegistration({
  chain, inputs, outputs:[{valueSatoshis:network.collateralSatoshis, scriptHex:payout}],
  collateralOutpoint:externalOut, boundCollateral:{coldKeyCommitment,bootstrapOwnerRoot:bootstrapRoot},
  service:'127.0.0.1:8369',pqVotingCommitment:'67'.repeat(32),operatorRewardBasisPoints:0,payoutScript:payout
});
const externalId = await wallet.prepare(externalRequest, origin, scope, lifetime);
assert.equal(wallet.getApproval(externalId).keys[0].id, 'master');
assert.equal(wallet.getApproval(externalId).review.fields.bootstrapOwnerRoot, bootstrapRoot);
assert.equal(externalRequest.transactionHex.includes(metadata.key.publicKey),false);
const externalResponse = await wallet.sign({id:externalId,password:'fixture',keyId:'master',authorizationId:'owner'});
assert.equal(externalResponse.complete,true);
const externalSigned={...externalRequest,transactionHex:externalResponse.transactionHex};
assert.ok(matchesSentryManagementIntent(externalRequest,externalSigned));
const externalCtx={shrincsOwnerReleaseProfile,chain,network:network.encoding,registration:metadata.registration, previousTransactions:[prev],allowOwnerPreparation:true,maxFeeSatoshis:'2000'};
assert.ok(await verifySentryManagementOperation(externalSigned,externalCtx));
const externalReview=reviewSentryManagementOperation(externalSigned,externalCtx);
const nonce=externalReview.fields.pqOwnerDerivationNonce;
const liveOwner=await deriveSentryOwnerKey(master,{proTxHash:sentryBootstrapOwnerAnchor(externalOut),keyVersion:1,nonce});
const liveRoot=sentryP2MRRoot(chain.genesisHash,'owner',liveOwner.publicKey);
assert.equal(externalReview.fields.pqOwnerCommitment,liveRoot);
assert.notEqual(liveRoot,bootstrapRoot);
wallet.publishFeeAuthorization(externalId);
const externalFee=wallet.prepareFeePsbt(externalResponse.transactionHex,origin);
assert.equal((await wallet.reviewFeePsbt(externalFee,externalResponse.transactionHex,lifetime)).fields.pqOwnerCommitment,liveRoot);
const feeRetry = decodeSentryTransaction(externalRequest.transactionHex);
const domain = {chain,inputs,collateralOutpoint:externalOut,boundCollateral:{coldKeyCommitment,bootstrapOwnerRoot:bootstrapRoot},service:'127.0.0.1:8369',
  pqVotingCommitment:'67'.repeat(32),operatorRewardBasisPoints:0,payoutScript:payout};
const feeChanged=buildSentryRegistration({...domain,outputs:[{valueSatoshis:(BigInt(network.collateralSatoshis)-1n).toString(),scriptHex:payout}]});
const feeRetryId=await wallet.prepare(feeChanged,origin,scope,lifetime);
const retry=await wallet.sign({id:feeRetryId,password:'fixture',keyId:'master',authorizationId:'owner'});
assert.equal(reviewSentryManagementOperation({...feeChanged,transactionHex:retry.transactionHex},externalCtx).fields.pqOwnerCommitment,liveRoot);
const switched=buildSentryRegistration({...domain,outputs:feeRetry.outputs.filter(o=>!o.scriptHex.startsWith('6a')),operatorRewardBasisPoints:10});
const switchId=await wallet.prepare(switched,origin,scope,lifetime);
await assert.rejects(wallet.sign({id:switchId,password:'fixture',keyId:'master',authorizationId:'owner'}),/Used bootstrap owner/);
delete metadata.registration;

// The active account must own a specifically selected PAYMENT coin before approval.
const paymentRoot = sentryP2MRRoot(chain.genesisHash,'payment','67'.repeat(48));
const selectedParent=tx.clone();selectedParent.outs[0].script=Buffer.from('5220'+paymentRoot,'hex');
const selectedInput={txid:selectedParent.getId(),vout:0};transactionsById.set(selectedInput.txid,selectedParent.toHex());
const selectedColdKey = '69'.repeat(48);
const fundedSelected=buildSentryRegistration({
  chain,inputs:[selectedInput],outputs:[{valueSatoshis:network.collateralSatoshis,scriptHex:'5220'+sentryP2MRRoot(chain.genesisHash,'collateral',selectedColdKey)}],
  fundingOutpoint:selectedInput,fundingCollateralKeyCommitment:sentryColdKeyCommitment(chain.genesisHash,selectedColdKey),
  collateralOutpoint:{txid:'00'.repeat(32),vout:0}, service:'127.0.0.1:8369',pqOwnerCommitment:'50'.repeat(32),
  pqVotingCommitment:'51'.repeat(32), operatorRewardBasisPoints:0,payoutScript:payout
});
await assert.rejects(wallet.prepare(fundedSelected,origin,scope,lifetime),/Select the P2MR payment account/);
scope.selectedPaymentAddress=sentryP2MRAddress(paymentRoot,'tsys');
const selectedId=await wallet.prepare(fundedSelected,origin,scope,lifetime);
assert.equal(wallet.getApproval(selectedId).review.fields.selectedFundingOutpoint,selectedInput.txid+':0');
assert.equal((await wallet.sign({id:selectedId,password:'fixture',keyId:''})).complete,true);
delete scope.selectedPaymentAddress;
metadata.node = {
  proTxHash: nodeId,
  service: '127.0.0.1:8369',
  operatorPublicKey: '31'.repeat(48),
  operatorPayoutScript: '',
  ownerKeyId: '00'.repeat(20),
  votingKeyId: '00'.repeat(20),
  payoutScript: payout,
  pqVotingCommitment: '63'.repeat(32),
  collateralOutpoint: priorOut,
  pqOwnerRecord: {
    commitment: sentryP2MRRoot(
      chain.genesisHash,
      'owner',
      metadata.key.publicKey
    ),
    keyVersion: 1,
    leafVersion: 0xc6,
    activatedHeight: 102,
  },
};

// A restored master reconstructs the first live owner from collateral and the confirmed nonce.
const previouslyRegistered=metadata.node;
metadata.node={...previouslyRegistered,collateralOutpoint:externalOut,boundCollateral:{coldKeyCommitment,bootstrapOwnerRoot:bootstrapRoot},
  pqOwnerRecord:{commitment:liveRoot,keyVersion:1,leafVersion:0xc6,activatedHeight:102,derivationNonce:nonce}};
const firstUpdate=buildSentryRegistrarUpdate({chain,node:metadata.node,inputs,outputs:[{valueSatoshis:network.collateralSatoshis,scriptHex:payout}]});
const firstUpdateId=await wallet.prepare(firstUpdate,origin,scope,lifetime);
const firstSigned=await wallet.sign({id:firstUpdateId,password:'fixture',keyId:'master',authorizationId:'owner'});
assert.equal(firstSigned.complete,true);
assert.equal(matchesSentryManagementIntent(firstUpdate,{...firstUpdate,transactionHex:firstSigned.transactionHex}),true);
delete metadata.node;
metadata.registration=externalCtx.registration;
const retiredId=await wallet.prepare(feeChanged,origin,scope,lifetime);
await assert.rejects(wallet.sign({id:retiredId,password:'fixture',keyId:'master',authorizationId:'owner'}),/Used bootstrap owner/);
delete metadata.registration;
metadata.node=previouslyRegistered;
const boundContext = {
  shrincsOwnerReleaseProfile,
  chain,
  network: network.encoding,
  node: metadata.node,
  registeredCollateralTransactionHex: prior.toHex(),
  previousTransactions: [prev],
  maxFeeSatoshis: '2000',
};
const draft = buildSentryRegistrarUpdate({
  chain,
  node: metadata.node,
  inputs,
  outputs: [{ valueSatoshis: network.collateralSatoshis, scriptHex: payout }],
});
const ownerId = await wallet.prepare(draft, origin, scope, lifetime);
assert.equal(
  wallet.getApproval(ownerId).review.fields.ownerSuccessorMode,
  'automatic'
);
assert.equal(wallet.getApproval(ownerId).keys[0].id, 'master');
const signed = await wallet.sign({
  id: ownerId,
  keyId: 'master',
  authorizationId: 'owner',
  password: 'fixture',
});
assert.equal(signed.complete, true);
assert.ok(
  matchesSentryManagementIntent(draft, {
    ...draft,
    transactionHex: signed.transactionHex,
  })
);
assert.ok(
  await verifySentryManagementOperation(
    { ...draft, transactionHex: signed.transactionHex },
    boundContext
  )
);
console.log(
  'Pali PQ internal registration, reservation, fee grant, and blinded owner rotation verified'
);

const keyCommitment = 'ba'.repeat(32);
const dest =
  '5220' + sentryCollateralRootFromCommitment(chain.genesisHash, keyCommitment);
const roll = buildSentryRegistrarUpdate({
  chain,
  node: metadata.node,
  inputs: [...inputs, priorOut],
  outputs: [
    { valueSatoshis: network.collateralSatoshis, scriptHex: payout },
    { valueSatoshis: network.collateralSatoshis, scriptHex: dest },
  ],
  collateralRollover: { outputIndex: 1, keyCommitment },
});
const rid = await wallet.prepare(roll, origin, scope, lifetime);
assert.equal(
  wallet.getApproval(rid).review.fields.collateralAddress,
  sentryP2MRAddress(dest.slice(4), 'tsys')
);
const rolled = await wallet.sign({
  id: rid,
  keyId: 'master',
  authorizationId: 'owner',
  password: 'fixture',
});
assert.equal(rolled.complete, true);
assert.equal(metadata.reserved.rolloverFor, nodeId);
assert.equal(
  metadata.reserved.txid,
  decodeSentryTransaction(rolled.transactionHex).txid
);
wallet.publishFeeAuthorization(rid);
const token = wallet.prepareFeePsbt(rolled.transactionHex, origin);
assert.deepEqual(
  (await wallet.reviewFeePsbt(token, rolled.transactionHex, lifetime))
    .authorizedCollateralInput,
  priorOut
);
await signFunding(rolled, token, [tx, prior], priorOut);
console.log(
  'Pali blinded native-witness collateral rollover verified through replacement reservation and original-input fee authorization'
);

const voter = await executeSentryCryptoJob(
  { type: 'import', role: 'voting', scheme: 'shrincs-sha256', genesisHash: chain.genesisHash,
    secretKey: '75'.repeat(48) },
  () => {}
);
metadata.key = voter;
metadata.keys = [
  {
    id: 'delegate',
    role: 'voting',
    label: 'Delegate',
    scheme: voter.scheme,
    publicKey: voter.publicKey,
    network: 'testnet',
  },
];
const signingBlock = { height: 1800, hash: '5b'.repeat(32) };
const proposalHash = '56'.repeat(32);
const voteNode = {
  proTxHash: nodeId,
  collateralOutpoint: priorOut,
  votingKeyId: sentryP2MRRoot(chain.genesisHash, 'voting', voter.publicKey),
  votingKeyVersion: 2,
  votingKeyActivatedHeight: 1700,
  ownerEnrolledHeight: 1600,
  ownerCommitment: metadata.node.pqOwnerRecord.commitment,
  valid: true,
};
const voteRequest = {
  version: 1,
  chain,
  proposalHash,
  signal: 'funding',
  outcome: 'yes',
  timestamp: Math.floor(Date.now() / 1000),
  nodes: [{ proTxHash: nodeId, collateralOutpoint: priorOut }],
};
const voteContext = {
  chain,
  signingBlock,
  proposalHash,
  proposal: { name: 'Fixture proposal' },
  nodes: [voteNode],
};
let voteRead = 0;
const readManagement = host.readJson;
host.readJson = async (url) => {
  const query = new URL(url).searchParams;
  assert.equal(query.get('proTxHashes'), nodeId);
  if (++voteRead === 2) {
    assert.equal(query.get('signingBlockHash'), signingBlock.hash);
    assert.equal(query.get('signingHeight'), String(signingBlock.height));
  }
  return voteContext;
};
const votes = new SharedSentryVoteApprovals(host);
const vid = await votes.prepare(voteRequest, origin, scope, lifetime);
assert.equal(votes.getApproval(vid).nodes[0].keyId, 'delegate');
const batch = await votes.sign({ id: vid, password: 'fixture' });
assert.equal(batch.votes.length, 1);
assert.ok(
  await verifySentryGovernanceVote(
    voteRequest,
    { ...voteContext, now: voteRequest.timestamp },
    batch.votes[0]
  )
);
const authorization = Buffer.from(batch.votes[0].voteSig, 'base64');
assert.equal(authorization.length, 5900);
assert.equal(authorization[74], 0xc4);
const wrongLeaf = Buffer.from(authorization);
wrongLeaf[74] = 0xc0;
assert.equal(
  await verifySentryGovernanceVote(
    voteRequest,
    { ...voteContext, now: voteRequest.timestamp },
    { ...batch.votes[0], voteSig: wrongLeaf.toString('base64') }
  ),
  false
);
console.log(
  'Pali funded governance vote matched the registered delegate and the explicit P2MR leaf version'
);
voteNode.boundCollateral = {coldKeyCommitment:sentryColdKeyCommitment(chain.genesisHash,voter.publicKey),bootstrapOwnerRoot:bootstrapRoot};
await assert.rejects(votes.prepare(voteRequest,origin,scope,lifetime), /bound cold collateral key/);

// Exercise the normal approval/signing path against an indexed Tanenbaum Core snapshot.
{
  const { createLocalSentryOwner, retireImportedSentryOwner } = await import('../../../source/wallet/sentryOwnerCustody.ts');
  const { sentryOwnerSlots, ownerSlotCreator } = await import('../../../source/wallet/sentryOwnerSlots.ts');
  let rows = new Map();
  const store = { async update(key, decide) {
    const value = decide(rows.get(key));
    if (value === undefined) return false;
    rows.set(key, value);
    return true;
  }};
  const journal = () => sentryOwnerSlots(store);
  const check = () => {};
  let saved;
  const { vaultId } = ownerSlotCreator(scope.rootPublicIdentity, 'master');
  const destination = { vaultId, network: 'testnet', seed: 'fixture', assertCurrent: check };
  await assert.rejects(createLocalSentryOwner(destination, 'Owner', () => assert.fail('inactive signer'),
    () => assert.fail('inactive save'), journal(), async () => false), /requires active rules/);
  await createLocalSentryOwner(destination,
    'Owner', executeSentryCryptoJob, async ({ entries }) => {
      saved = { ...entries[0].key };
      return [{ id: 'master', network: 'testnet', label: 'Owner', publicKey: saved.publicKey,
        scheme: saved.scheme, role: saved.role, ownerMaster: true }];
    }, journal(), async () => true);
  metadata.key = saved;
  metadata.keys = [{ id: 'master', network: 'testnet', label: 'Owner', publicKey: saved.publicKey,
    scheme: saved.scheme, role: saved.role, ownerMaster: true }];
  const bootstrap = sentryP2MRRoot(chain.genesisHash, 'owner', saved.publicKey, 0xc6);
  const collateral = prior.clone();
  collateral.outs[0].script = Buffer.from('5220' + boundCollateralP2MRRoot(chain.genesisHash, coldKeyCommitment, bootstrap), 'hex');
  const point = {txid: collateral.getId(), vout: 0};
  transactionsById.set(point.txid, collateral.toHex());
  metadata.registration = {collateralTransactionHex: collateral.toHex(), collateralVout: 0, requiredCollateralSatoshis: network.collateralSatoshis};
  delete metadata.node;
  const boundCollateral = { coldKeyCommitment, bootstrapOwnerRoot: bootstrap };
  const args = { ...domain, collateralOutpoint: point, boundCollateral, ownerLeafVersion: 0xc6,
    outputs: [{valueSatoshis: network.collateralSatoshis, scriptHex: payout}] };
  const draft = buildSentryRegistration(args);
  const status = {chain: 'test', blocks: 102, bestBlockHash: 'ba'.repeat(32),
    p2mr: {genesisHash: chain.genesisHash, nextBlockHeight: 103, preparationActive: true,
      shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1', shrincsOwnerActive: false}};
  const reopen = () => new SharedSentryOperationApprovals({ ...host, sentryOwnerSlots: journal(),
    async readJson(url, ...args) {
      const path = new URL(url).pathname;
      if (path === '/api/v2/') return {backend: status, blockbook: {inSync: true, bestHeight: status.blocks}};
      if (path === '/api/v2/block-index/' + status.blocks) return {blockHash: status.bestBlockHash};
      return readManagement(url, ...args);
    },
  });
  await assert.rejects(reopen().prepare(draft, origin, scope, lifetime), /requires active rules/);
  status.p2mr.shrincsOwnerActive = true;
  async function sign(request, length, wallet = scope) {
    const reopened = reopen();
    const id = await reopened.prepare(request, origin, wallet, lifetime);
    status.blocks++;
    status.p2mr.nextBlockHeight++;
    const result = await reopened.sign({ id, keyId: 'master', password: 'fixture', authorizationId: 'owner' });
    const signed = { ...request, transactionHex: result.transactionHex };
    const ctx = {chain, network: network.encoding, allowOwnerPreparation: true, previousTransactions: [prev],
      maxFeeSatoshis: '2000', node: metadata.node, registration: metadata.registration,
      registeredCollateralTransactionHex: collateral.toHex(), shrincsOwnerReleaseProfile: readShrincsOwnerReleaseProfile(5700, status)};
    assert.ok(await verifySentryManagementOperation(signed, ctx));
    const payload = utils.bitcoinjs.Transaction.fromHex(signed.transactionHex).outs.find(out => out.script[0] === 0x6a).script;
    const suffix = Buffer.from(payload).subarray(-length - 3);
    assert.equal(suffix[0], 0xfd);
    assert.equal(suffix.readUInt16LE(1), length);
    assert.equal(suffix[3], length === 548 ? 0xfe : 0xff);
    return reviewSentryManagementOperation(signed, ctx).fields;
  }
  const pendingWallet = reopen();
  const pendingOwner = await pendingWallet.prepare(draft, origin, scope, lifetime);
  status.p2mr.shrincsOwnerActive = false;
  await assert.rejects(pendingWallet.sign({ id: pendingOwner, keyId: 'master', password: 'fixture', authorizationId: 'owner' }),
    /requires active rules/);
  status.p2mr.shrincsOwnerActive = true;
  const registration = await sign(draft, 548);
  const retry = await sign(draft, 5777);
  assert.equal(retry.pqOwnerCommitment, registration.pqOwnerCommitment);
  delete metadata.registration;
  function confirm(fields, version) {
    metadata.node = {...previouslyRegistered, collateralOutpoint: point, boundCollateral,
      pqOwnerRecord: { commitment: fields.pqOwnerCommitment, keyVersion: version, leafVersion: 0xc6,
        activatedHeight: status.blocks, derivationNonce: fields.pqOwnerDerivationNonce }};
    return buildSentryRegistrarUpdate({chain, node: metadata.node, inputs, outputs: args.outputs, nextOwnerLeafVersion: 0xc6});
  }
  const first = confirm(registration, 1);
  const second = confirm(await sign(first, 548), 2);
  const third = confirm(await sign(second, 548), 3);
  await retireImportedSentryOwner(saved, journal(), check);
  const originRows = rows;
  const fourth = confirm(await sign(third, 5777), 4);
  rows = new Map();
  await retireImportedSentryOwner(saved, journal(), check);
  await sign(fourth, 5777);
  rows = originRows;
  await sign(fourth, 5777, { ...scope, rootPublicIdentity: 'other vault' });
  const fifth = confirm(await sign(fourth, 548), 5);
  await sign(fifth, 548);
  await sign(fifth, 5777);
  console.log('Owner registration, restore, two-wallet rotation and single-use compact successors verified');
}
