"""Build the Linux Node module in an extracted source tree and verify it offline."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def build():
    if not sys.platform.startswith("linux"):
        raise SystemExit("Use Linux with a native Rust toolchain and Node.js 24.")
    tree = Path(__file__).resolve().parents[1]
    core = tree / "opt" / "pulse-book"
    node = os.environ.get("NODE") or shutil.which("node") or "/opt/zerbit-paper/bin/node"
    subprocess.run([node, "-e", "require('node:sqlite')"], check=True)
    env = dict(os.environ, PULSE_NATIVE="required")
    # Keep compiler output outside the source snapshot by default.
    with tempfile.TemporaryDirectory(prefix="pulse-build-") as temp:
        target = Path(os.environ.get("CARGO_TARGET_DIR", temp)).resolve()
        cargo = ["cargo", "--locked", "--release", "--target-dir", str(target)]
        for args in (["test", "--lib"], ["build"]):
            subprocess.run([cargo[0], args[0], *cargo[1:], *args[1:]], cwd=core, check=True)
        dst = core / "pulse_book.node"
        if dst.is_symlink() or (dst.exists() and not dst.is_file()):
            raise ValueError(f"Unexpected destination {dst}")
        # A failed check restores the previous module, even with repeated builds.
        with tempfile.TemporaryDirectory(dir=core, prefix=".verify-") as scratch:
            candidate = Path(scratch) / "new.node"
            previous = Path(scratch) / "previous.node"
            shutil.copyfile(target / "release" / "libpulse_book.so", candidate)
            candidate.chmod(0o644)
            if dst.exists():
                os.link(dst, previous)
            os.replace(candidate, dst)
            try:
                for test in ("rust-parity", "check-feeds", "common-engine-test"):
                    subprocess.run([node, f"review/{test}.mjs"], cwd=tree, env=env,
                                   check=True, timeout=90)
            except BaseException:
                if previous.exists():
                    os.replace(previous, dst)
                else:
                    dst.unlink(missing_ok=True)
                raise
        print("Verified", dst)


if __name__ == "__main__":
    build()
