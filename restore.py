from pathlib import Path
import hashlib, json, shutil, tarfile
root = Path(__file__).resolve().parent
manifest = json.loads((root / 'manifest.json').read_text())
for name, digest in manifest.items():
    path = root / name
    if not path.exists():
        parts = sorted((root / 'chunks' / name).glob('*.part'))
        if not parts:
            raise FileNotFoundError(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as output:
            for part in parts:
                with part.open('rb') as source:
                    shutil.copyfileobj(source, output)
    with path.open('rb') as source:
        if hashlib.file_digest(source,'sha256').hexdigest() != digest:
            raise ValueError(name)
print('Verified', len(manifest), 'files')
cache = root / 'work/github-audit/git'
if not cache.exists():
    with tarfile.open(root / 'audit-cache.tar') as archive:
        archive.extractall(cache,filter='data')
