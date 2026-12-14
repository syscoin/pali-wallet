import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFixtureSigner } from './development-signer.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import assert from 'node:assert/strict';
import { dataSlice, getBytes } from 'ethers';
import { fixture, input, pay } from './eip8141-guardian-payment-fixture.mjs';
import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';

const wasm = await WebAssembly.compile(
  readFileSync(new URL('./private-signer.wasm', import.meta.url))
);

export async function pair(compact) {
  const { client, device, state } = fixture();
  const owner = await createFixtureSigner(wasm, randomBytes(48), compact, 'zksys');
  const partner = await createFixtureSigner(wasm, randomBytes(48), compact, 'zksys');
  const signatureBytes = compact ? 548 : 5777;
  const plan = {
    ...input,
    action: pay,
    owner: { ...input.owner, publicKey: owner.publicKey },
    approver: { ...input.approver, publicKey: partner.publicKey },
    signatureBytes,
    approvalSignatureBytes: signatureBytes,
  };
  const commit = (key, i) => ownerCommitment(device.chainId, i, key.salt, key.publicKey);
  state.commitment = commit(plan.owner, 1n);
  state.guardian.approvalCommitment = commit(plan.approver, 0n);
  state.guardian.delay = 0n;
  const deviceFor = async (key, role) => {
    const local = {
      ...device,
      role,
      sign: (digest) => key.sign(getBytes(digest)),
      verify: (digest, witness) => key.verifyProof(getBytes(digest), getBytes(witness)),
    };
    const prepared = await prepareGuardianDevice(client, plan, local);
    return {
      client,
      prepared,
      device: { ...local, sign: assert.fail, approve: assert.fail },
      current: () => true,
    };
  };
  const first = await deviceFor(owner, 'owner');
  const second = await deviceFor(partner, 'approver');
  const grant = await first.prepared.authorize();
  const signed = await second.prepared.authorize(grant);
  const approval = {
    ...grant,
    signature: dataSlice(decodeFrameTransaction(signed.raw).frames[1].data, 112),
  };
  return { first, second, state, grant, approval, signed };
}
