"""Build and check both Linux Rust components in an extracted source copy."""
from contextlib import ExitStack, contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


@contextmanager
def install(source, dst, mode):
    if dst.is_symlink() or (dst.exists() and not dst.is_file()):
        raise ValueError(f"Unexpected destination {dst}")
    with tempfile.TemporaryDirectory(dir=dst.parent, prefix=".verify-") as work:
        candidate, previous = Path(work) / "new", Path(work) / "previous"
        shutil.copyfile(source, candidate)
        candidate.chmod(mode)
        if dst.exists():
            os.link(dst, previous)
        os.replace(candidate, dst)
        try:
            yield
        except BaseException:
            if previous.exists():
                os.replace(previous, dst)
            else:
                dst.unlink(missing_ok=True)
            raise


def build():
    if not sys.platform.startswith("linux"):
        raise SystemExit("Use Linux with a native Rust toolchain and Node.js 24.")
    tree = Path(__file__).resolve().parents[1]
    core, wire = (tree / "opt" / name for name in ("pulse-book", "pulse-wire"))
    node = os.environ.get("NODE") or shutil.which("node") or "/opt/zerbit-paper/bin/node"
    subprocess.run([node, "-e", "require('node:sqlite')"], check=True)
    env = dict(os.environ, PULSE_NATIVE="required")
    with tempfile.TemporaryDirectory(prefix="pulse-build-") as temp:
        target = Path(os.environ.get("CARGO_TARGET_DIR", temp)).resolve()
        for crate in (core, wire):
            for op in ("test", "build"):
                args = ["cargo", op, "--locked", "--release", "--target-dir", str(target / crate.name)]
                subprocess.run(args, cwd=crate, check=True)
        helper = wire / "pulse-wire"
        module = core / "pulse_book.node"
        with ExitStack() as stack:
            stack.enter_context(install(target / core.name / "release" / "libpulse_book.so", module, 0o644))
            stack.enter_context(install(target / wire.name / "release" / "pulse-wire", helper, 0o755))
            # EOF without a subscription must exit without opening a socket.
            subprocess.run([helper], input=b"", check=True, timeout=10)
            for test in ("rust-parity", "check-feeds", "common-engine-test", "wire-test"):
                subprocess.run([node, f"review/{test}.mjs"], cwd=tree, env=env, check=True, timeout=90)
        print("Verified", module, helper)


if __name__ == "__main__":
    build()
