"""Exercise restored SYS MAX and one-use change on a fresh synthetic Android emulator."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time


PACKAGE = "com.paliwallet.qualification"
REPORT = f"/data/user/0/{PACKAGE}/files/payment-history-"
PHASES = ("first", "restart", "issue", "spend", "speed-up", "cancel")
EXPECTED = {
    "first": {"earlier": 32, "last": 0, "pending": True},
    "restart": {"earlier": 1, "inputUnits": "205000", "recipientUnits": "201905",
                "feeUnits": "3095", "signatureBytes": [5777, 5777]},
    "issue": {"signatureBytes": [5777]},
    "spend": {"signatureBytes": [548], "secondReservationRefused": True},
    "speed-up": {"signatureBytes": [5777], "changeVout": 1},
    "cancel": {"signatureBytes": [5777], "changeVout": 0},
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--avd", required=True)
    parser.add_argument("--adb-port", default=5037, type=int)
    parser.add_argument("apk", type=Path)
    parser.add_argument("evidence", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"emulator-[0-9]{4,5}", args.serial) or not 1 <= args.adb_port <= 65535:
        parser.error("expected an emulator serial and local ADB server port")
    sdk = Path(os.environ["ANDROID_HOME"])
    apk = args.apk.resolve(strict=True)
    badging = subprocess.check_output([sdk / "build-tools/37.0.0/aapt", "dump", "badging", apk], text=True)
    if not badging.startswith(f"package: name='{PACKAGE}' "):
        parser.error("expected the isolated qualification APK")

    def adb(*argv, check=True, timeout=30):
        result = subprocess.run(
            [sdk / "platform-tools/adb", "-H", "127.0.0.1", "-P", str(args.adb_port),
             "-s", args.serial, *argv], capture_output=True, text=True, timeout=timeout, check=check,
        )
        return result.stdout.strip() if result.returncode == 0 else ""

    def require_fresh_avd():
        if (adb("emu", "avd", "name").partition("\n")[0] != args.avd or
                adb("shell", "getprop", "ro.boot.qemu") != "1" or
                adb("shell", "getprop", "sys.boot_completed") != "1" or
                adb("shell", "getprop", "ro.build.version.sdk") != "35"):
            raise RuntimeError("expected the named booted API 35 emulator")
        if adb("shell", "pm", "path", PACKAGE, check=False):
            raise RuntimeError("expected a fresh synthetic AVD without the qualification app")

    require_fresh_avd()
    args.evidence.mkdir(parents=True, exist_ok=False)
    subprocess.run([
        "node", Path(__file__).with_name("payment-android-readiness.cjs"), args.serial,
        str(args.adb_port), args.evidence / "android-root-readiness.json",
    ], check=True, timeout=120)
    require_fresh_avd()
    adb("shell", "svc", "wifi", "disable")
    adb("shell", "svc", "data", "disable")
    adb("install", str(apk), timeout=120)
    with apk.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    (args.evidence / "apk.sha256").write_text(digest + "\n")
    pids, sessions = set(), set()
    last_txid, last_fee = "", 0
    for phase in PHASES:
        if pids:
            adb("shell", "am", "force-stop", PACKAGE)
            if adb("shell", "pidof", PACKAGE, check=False):
                raise RuntimeError("previous process still running")
        adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
        pid = adb("shell", "pidof", PACKAGE)
        if not pid.isdecimal() or pid in pids:
            raise RuntimeError(f"{phase}: expected a new process")
        pids.add(pid)
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            error = adb("shell", "cat", REPORT + "error.json", check=False)
            if error:
                raise RuntimeError(f"{phase}: {json.loads(error).get('message', 'fixture failed')}")
            raw = adb("shell", "cat", REPORT + phase + ".json", check=False)
            if raw:
                break
            if adb("shell", "pidof", PACKAGE, check=False) != pid:
                raise RuntimeError(f"{phase}: process exited before its report")
            time.sleep(1)
        else:
            raise TimeoutError(f"{phase}: no completion report")
        result = json.loads(raw)
        wanted = {**EXPECTED[phase], "phase": phase, "storage": "native-protected-sqlcipher"}
        session = result.get("sessionId")
        if (any(result.get(k) != v for k, v in wanted.items()) or
                not session or session in sessions or (phase == "restart" and result.get("last", 0) < 1)):
            raise RuntimeError(f"{phase}: unexpected payment history report")
        sessions.add(session)
        summary = {**wanted, "processId": pid, "sessionId": session}
        if phase in ("speed-up", "cancel"):
            fee = int(result["feeUnits"])
            if result.get("previousTxid") != last_txid or fee <= last_fee:
                raise RuntimeError(f"{phase}: replacement identity or fee mismatch")
            summary.update(previousTxid=last_txid, feeUnits=str(fee))
            last_fee = fee
        if "txid" in result:
            last_txid = result["txid"]
            if not re.fullmatch(r"[a-f0-9]{64}", last_txid):
                raise RuntimeError(f"{phase}: invalid transaction ID")
            summary["txid"] = last_txid
        if phase == "restart":
            summary["last"] = result["last"]
        (args.evidence / f"{phase}.json").write_text(json.dumps(summary, indent=2) + "\n")
        print(f"{phase} passed (process {pid})", flush=True)


if __name__ == "__main__":
    main()
