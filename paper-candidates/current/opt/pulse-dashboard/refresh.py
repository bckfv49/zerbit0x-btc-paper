"""Refresh read-only dashboard. No network, order submission or portfolio writes."""
import contextlib
import gc
import hashlib
import os
from pathlib import Path
import runpy
import sys
import time

ROOT = Path(__file__).resolve().parent
LIMIT = 128 * 1024 * 1024  # per cycle, original input bytes
MAX_BLOCKS = 512
MAX_RSS_KIB = 350 * 1024


class Memo:
    def __init__(self):
        self.entries = {}

    def begin(self):
        self.previous, self.entries = self.entries, {}
        self.used = self.hits = self.misses = 0

    def get(self, key, batch, project):
        # A late payout/correction can affect any old row. Fingerprint every
        # record with its length and in original order, without trusting mtime.
        digest = hashlib.sha256()
        size = 0
        for value, in batch:
            raw = value.encode('utf-8')
            digest.update(len(raw).to_bytes(8, 'big'))
            digest.update(raw)
            size += len(raw)
        ident = digest.digest()
        saved = self.previous.pop(key, None)
        if saved is not None and saved[0] == ident:
            result = saved[1]
            self.hits += 1
        else:
            result = project(batch)
            self.misses += 1
        # The paired-account check can re-read the same source twice.
        # The second pass is cold and can never inherit a stale first pass.
        self.entries.pop(key, None)
        if self.used + size <= LIMIT and len(self.entries) < MAX_BLOCKS:
            self.used += size
            self.entries[key] = (ident, result)
        return result

    def end(self):
        self.previous.clear()


def render(memo, dest):
    memo.begin()
    # Coverage reads its timestamp and saved counters at import time.
    sys.modules.pop('coverage', None)
    temp = dest.with_name('data.tmp')
    try:
        with temp.open('w', encoding='utf8') as stream, contextlib.redirect_stdout(stream):
            runpy.run_path(str(ROOT / 'read.py'), init_globals={'_memo':memo}, run_name='__main__')
        if not temp.stat().st_size:
            raise RuntimeError('Empty dashboard')
        os.replace(temp, dest)
    finally:
        memo.end()
        gc.collect()


def version():
    return {f.name:(f.stat().st_ino, f.stat().st_mtime_ns) for f in ROOT.glob('*.py')}


def main():
    memo = Memo()
    initial = version()
    while version() == initial:
        cpu = time.process_time()
        start = time.monotonic()
        render(memo, Path('/var/cache/pulse-dashboard/data'))
        rss = int(Path('/proc/self/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE') // 1024
        print(f'Pulse refresh cpu={time.process_time()-cpu:.3f}s wall={time.monotonic()-start:.3f}s '
              f'reused={memo.hits} rebuilt={memo.misses} rss_kib={rss}', file=sys.stderr, flush=True)
        time.sleep(22)
        if rss > MAX_RSS_KIB:
            print('Pulse cache memory threshold, returning to one-shot mode', file=sys.stderr)
            return
    print('Pulse reader changed, reloading in one-shot mode', file=sys.stderr)


if __name__ == '__main__':
    main()
