"""Run supplied tests from a temporary directory with Windows-compatible file URLs."""
import tempfile,subprocess,sys,os
from pathlib import Path
src=Path(__file__).resolve().parent
def comparison(root):
    root=root.resolve()
    with tempfile.TemporaryDirectory(prefix='five-supplied-') as name:
        w=Path(name)
        env=dict(os.environ,TMPDIR=name,TEMP=name,TMP=name,NO_COLOR='1',NODE_NO_WARNINGS='1',PAPER_ONLY='1',PULSE_NATIVE='off')
        for file in ['five-ledger-direct.mjs','five-offtick-e2e.mjs']:
            s=(src/file).read_text(encoding='utf-8-sig')
            s=s.replace("mkdtempSync('/tmp/f-')","mkdtempSync('f-')").replace("readFileSync(root+'/pulse-five/live.mjs','utf8')","readFileSync(new URL(root+'/pulse-five/live.mjs'),'utf8')")
            # The ledger owns a second SQLite connection for the writer lock.
            # A simulated restart must close the ledger, not just its data handle.
            s=s.replace('ledger.db.close()', 'ledger.close()').replace('l.db.close()', 'l.close()')
            (w/file).write_text(s,encoding='utf-8')
            r=subprocess.run(['node',file,root.as_uri()],cwd=w,env=env,capture_output=True,timeout=60,check=True)
            print(file)
            print(r.stdout.decode().strip())
if __name__=='__main__':
    for name in ['baseline','candidate']:
        print(name)
        comparison(src/name/'opt')
