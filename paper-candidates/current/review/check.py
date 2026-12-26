"""Verify the deployment export offline. No trading services are started."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
entries = (root / 'SHA256SUMS').read_text(encoding='utf-8').splitlines()
for line in entries:
    expected, name = line.split('  ', 1)
    if hashlib.sha256((root / name).read_bytes()).hexdigest() != expected:
        raise ValueError(f'Checksum mismatch: {name}')

tests = []
for path in sorted((root / 'opt').rglob('*')):
    if not path.is_file():
        continue
    if path.suffix == '.py':
        compile(path.read_bytes(), str(path), 'exec')
    if path.suffix == '.json':
        json.loads(path.read_bytes())
    if path.suffix == '.mjs':
        subprocess.run(['node', '--check', str(path)], check=True)
        if path.name.endswith('test.mjs') and 'review1' not in path.parts:
            tests.append(path)
tests.append(root / 'review' / 'gravia-test.mjs')
tests.append(root / 'review' / 'common-engine-test.mjs')
tests.append(root / 'review' / 'check-feeds.mjs')
tests.append(root / 'review' / 'rust-parity.mjs')
tests.append(root / 'review' / 'wire-test.mjs')
tests.append(root / 'review' / 'shared-market-test.mjs')
tests.append(root / 'review' / 'near-test.mjs')
for name in ('trader-test.mjs', 'trader-lab-test.mjs', 'quality-test.mjs'):
    tests.append(root / 'review' / name)
tests.append(root / 'review' / 'execution-fixes.mjs')
tests.append(root / 'review' / 'single-cycle.mjs')
tests.append(root / 'review' / 'entry-live.mjs')
tests.append(root / 'review' / 'entry-tests.mjs')
tests.append(root / 'review' / 'entry-limit.mjs')
tests.append(root / 'opt' / 'pulse-nex-watch' / 'check.mjs')
tests.append(root / 'review' / 'settlement-failures.mjs')
tests.append(root / 'review' / 'tick-grid.mjs')
tests.append(root / 'review' / 'tick-rotation.mjs')
tests.append(root / 'review' / 'lag-test.mjs')
tests.append(root / 'review' / 'execution-proof.mjs')
for name in ('audit-prices.mjs','audit-depth.mjs','audit-feeds-prints.mjs','audit-feeds-proof.mjs'):
    tests.append(root / 'review' / name)
tests.append(root / 'review' / 'history-test.mjs')
if len(tests) != 43:
    raise ValueError(f'Unexpected test inventory: {len(tests)+10}')
for test in tests:
    subprocess.run(['node', test.name], cwd=test.parent, check=True, timeout=30)
subprocess.run([sys.executable, '-B', str(root / 'review' / 'legacy-test.py')], check=True, timeout=30)
subprocess.run([sys.executable, '-B', str(root / 'review' / 'check-guard.py')], check=True, timeout=30)
subprocess.run([sys.executable, '-B', str(root / 'review' / 'check-reaction.py')], check=True, timeout=30)
for name in ('audit-ui.py', 'check-risk.py', 'check-selection.py', 'check-first.py', 'check-reader.py', 'check-lag.py', 'check-refresh.py'):
    subprocess.run([sys.executable, '-B', str(root / 'review' / name)], check=True, timeout=30)
print(f'Verified {len(entries)} files and {len(tests)+10} test programs.')
