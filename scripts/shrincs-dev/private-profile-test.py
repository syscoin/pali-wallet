"""Run the Pali private profile against a local OS checkout and actual binaries."""
import contextlib
import hashlib
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile

script = Path(__file__).with_name("private-profile.mjs")
wasm, server, native, guest = map(Path, sys.argv[1:])
def digest(path):
    return "0x" + hashlib.sha256(path.read_bytes()).hexdigest()

with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp)
    vault, genesis, auth = (base / x for x in ("wallet", "genesis.json", "auth"))
    auth.write_text(secrets.token_hex(32))
    auth.chmod(0o600)
    password = base / "password"
    password.write_bytes(secrets.token_bytes(32))
    password.chmod(0o600)
    def wallet(*args, ok=True):
        # The wallet accepts the password via an inherited local FD, never argv.
        result = subprocess.run(["/bin/sh", "-c", 'exec 3<"$1"; shift; exec "$@"',
                                 "sh", password, "node", script, wasm, args[0], vault, *args[1:]],
                                capture_output=True, text=True)
        if not ok:
            assert result.returncode != 0
            return
        if result.returncode:
            raise RuntimeError(result.stderr)
        return json.loads(result.stdout)
    sender = wallet("create")["sender"]
    assert wallet("address")["sender"] == sender
    manifest = dict(profile="shrincs-private-v1",chain_id=31337,sender=sender,balance=str(10**18),
                    network_salt="0x"+secrets.token_hex(32),native_sha256=digest(native),guest_sha256=digest(guest))
    genesis.write_text(json.dumps(manifest))
    wrong = base / "wrong-key"
    wrong.write_text(secrets.token_hex(32))
    wrong.chmod(0o600)
    @contextlib.contextmanager
    def node():
        proc = subprocess.Popen([sys.executable,server,"--datadir",base/"ledger","--genesis",genesis,
                                 "--auth-key",auth,"--native",native,"--guest",guest,"--port","0"],
                                stdout=subprocess.PIPE, text=True)
        try:
            line = proc.stdout.readline()
            if not line: raise RuntimeError("Private node did not start")
            from urllib.parse import urlparse
            yield str(urlparse(json.loads(line)["url"]).port)
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    recipient = "0x" + secrets.token_hex(20)
    receipts = []
    with node() as port:
        wallet("status",genesis,port,wrong,ok=False)
        for value, success in [(100,True),(10**18,False)]:
            receipt=wallet("send",genesis,port,auth,recipient,str(value))
            assert receipt["action_success"] is success
            receipts.append(receipt)
    with node() as port:
        state=wallet("status",genesis,port,auth)
        assert state["nonce"] == 2 and state["root"] == receipts[-1]["root"]
        for receipt in receipts:
            reopened=wallet("receipt",genesis,port,auth,receipt["transaction_id"])
            assert reopened["root"]==receipt["root"]
        receipts.append(wallet("send",genesis,port,auth,recipient,"101"))
        assert receipts[-1]["rotation"]==3 and receipts[-1]["action_success"]
    print(json.dumps([dict(id=r["transaction_id"],root=r["root"],success=r["action_success"],rotation=r["rotation"]) for r in receipts]))
