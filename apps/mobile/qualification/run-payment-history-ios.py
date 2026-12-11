"""Run the public SYS restart fixture in a new CoreSimulator device."""
import argparse
import json
import os
import plistlib
from pathlib import Path
import signal
import subprocess
import time
import uuid

BUNDLE = 'com.paliwallet.qualification'
PHASES = ('first', 'restart', 'issue', 'spend', 'speed-up', 'cancel')


def sim(*args, timeout=240):
    return subprocess.check_output(['xcrun', 'simctl', *args], text=True, timeout=timeout).strip()


def collect(device, phase, documents, prior_sessions):
    process = int(sim('launch', device, BUNDLE).rsplit(': ', 1)[-1])
    report = documents / f'payment-history-{phase}.json'
    error = documents / 'payment-history-error.json'
    deadline = time.monotonic() + 360
    while not report.exists():
        if error.exists():
            raise RuntimeError(f'{phase}: {error.read_text()[:500]}')
        if time.monotonic() >= deadline:
            stage = documents / 'payment-history-stage.txt'
            raise TimeoutError(f'{phase}: {stage.read_text() if stage.exists() else "launch"}')
        time.sleep(.5)

    row = json.loads(report.read_text())
    if row['phase'] != phase or row['storage'] != 'qualification-sqlcipher' or row['sessionId'] in prior_sessions:
        raise ValueError(f'Invalid phase or process evidence for {phase}')
    prior_sessions.add(row['sessionId'])
    if phase == 'first':
        if row['earlier'] != 32 or row['last'] != 0 or row['pending'] is not True:
            raise ValueError('The first MAX did not stop before the 33rd parent')
    else:
        expected = {'restart': [5777, 5777], 'spend': [548]}.get(phase, [5777])
        if row['signatureBytes'] != expected:
            raise ValueError(f'Wrong signature lengths at {phase}')
        if phase == 'restart' and (row['earlier'] != 1 or row['last'] < 1 or row['inputUnits'] != '205000'
                                    or int(row['recipientUnits']) + int(row['feeUnits']) != 205000):
            raise ValueError('Cold MAX did not include both funded outputs')
        if phase == 'spend' and row['secondReservationRefused'] is not True:
            raise ValueError('A second use of the compact signer was accepted')
        if phase in ('speed-up', 'cancel') and row['changeVout'] != (1 if phase == 'speed-up' else 0):
            raise ValueError('Wrong replacement marker output')

    # Verify the OS PID belongs to this new simulator before terminating it.
    executable = subprocess.check_output(['ps', '-p', str(process), '-o', 'command='], text=True).strip()
    if f'/Devices/{device}/' not in executable or '/PaliQualification.app/PaliQualification' not in executable:
        raise RuntimeError('The launched PID is outside the disposable fixture')
    os.kill(process, signal.SIGKILL)
    for _ in range(60):
        if subprocess.run(['ps', '-p', str(process)], stdout=subprocess.DEVNULL).returncode:
            break
        time.sleep(.1)
    else:
        raise RuntimeError('Fixture process survived SIGKILL')
    return {**{k: v for k, v in row.items() if k != 'publicParentHex'}, 'pid': process}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--app', required=True, type=Path)
    cli.add_argument('--runtime', required=True, help='Installed iOS simulator runtime identifier')
    cli.add_argument('--device-type', default='com.apple.CoreSimulator.SimDeviceType.iPhone-17')
    cli.add_argument('--evidence', required=True, type=Path)
    args = cli.parse_args()
    app = args.app.resolve()
    if plistlib.loads((app / 'Info.plist').read_bytes())['CFBundleIdentifier'] != BUNDLE:
        raise ValueError('Expected the isolated Pali qualification build')
    if args.evidence.exists():
        raise FileExistsError(args.evidence)
    device = sim('create', f'Pali SYS qualification {uuid.uuid4().hex[:8]}', args.device_type, args.runtime)
    try:
        sim('boot', device)
        sim('bootstatus', device, '-b', timeout=600)
        sim('install', device, str(app))
        docs = Path(sim('get_app_container', device, BUNDLE, 'data')) / 'Documents'
        sessions = set()
        rows = {}
        for phase in PHASES:
            rows[phase] = collect(device, phase, docs, sessions)
            print(f'{phase} passed in process {rows[phase]["pid"]}', flush=True)
        if rows['speed-up']['previousTxid'] != rows['spend']['txid'] or rows['cancel']['previousTxid'] != rows['speed-up']['txid']:
            raise ValueError('The replacement lineage changed')
        args.evidence.write_text(json.dumps({'runtime': args.runtime, 'results': rows}, indent=2) + '\n')
    finally:
        try:
            sim('shutdown', device)
        finally:
            sim('delete', device)


if __name__ == '__main__':
    main()
