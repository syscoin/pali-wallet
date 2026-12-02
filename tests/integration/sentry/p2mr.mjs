import assert from 'node:assert/strict';
import { DERIVED_OWNER_RECORD } from './coreOwnerBackup.ts';
import { utils } from 'syscoinjs-lib';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { signVerifiedPsbt } from '../../../source/wallet/psbtApprovals.ts';
import { assertUtxoSoftwareSpend } from '../../../source/shared/utxoSoftwareCustody.ts';
import {
  buildSentryRegistration,
  buildSentryRegistrarUpdate,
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
  '5220' + sentryP2MRRoot(chain.genesisHash, 'collateral', '45'.repeat(32));
const request = buildSentryRegistration({
  chain,
  inputs,
  outputs: [{ valueSatoshis: network.collateralSatoshis, scriptHex: cold }],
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
const host = {
  captureScope: () => scope,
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
    if (pathname.startsWith('/api/v2/tx/')) {
      const txid = pathname.slice('/api/v2/tx/'.length);
      const hex = transactionsById.get(txid);
      assert.ok(hex, `Missing fixture transaction ${txid}`);
      return { hex };
    }
    return { chain, node: metadata.node, allowOwnerPreparation: true };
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
metadata.key = await executeSentryCryptoJob(
  {
    type: 'importOwnerMaster',
    secretKey: DERIVED_OWNER_RECORD,
    genesisHash: chain.genesisHash,
  },
  () => {}
);
const summary = {
  role: metadata.key.role,
  scheme: metadata.key.scheme,
  publicKey: metadata.key.publicKey,
  ownerMaster: true,
};
metadata.keys = [
  { ...summary, id: 'master', network: 'testnet', label: 'My owner' },
];
metadata.node = {
  proTxHash: nodeId,
  service: '127.0.0.1:8369',
  operatorPublicKey: '31'.repeat(32),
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
    activatedHeight: 102,
  },
};
const boundContext = {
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
  {
    type: 'deriveOwner',
    secretKey:
      '75'.repeat(32) +
      Buffer.from(chain.genesisHash, 'hex').reverse().toString('hex'),
  },
  () => {}
);
metadata.key = { ...voter, role: 'voting' };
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
assert.equal(authorization.length, 7963);
assert.equal(authorization[74], 0xc2);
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
