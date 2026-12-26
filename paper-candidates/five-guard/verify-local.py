"""Reproduce the local paper tests in fresh directories. Python 3.10+, Node 24, Git."""
from pathlib import Path
import tempfile,hashlib,subprocess,csv,json,sys,os,re,shutil,collections
src=Path(__file__).resolve().parent
def check(ok,why):
    if not ok: raise RuntimeError(why)
def sha(f): return hashlib.sha256(f.read_bytes()).hexdigest()
def tree(folder):return {f.relative_to(folder).as_posix():sha(f) for f in folder.rglob('*') if f.is_file()}
def run(cmd,cwd,env,failed=False):
    r=subprocess.run(cmd,cwd=cwd,env=env,capture_output=True,timeout=300)
    s=(r.stdout+r.stderr).decode('utf8','replace').replace('\r','')
    check(r.returncode==int(failed),(cmd,r.returncode,s[-1800:]))
    return s
def matrix(s):
    check(not any(k in s for k in ('uncaughtException','ERR_MODULE_NOT_FOUND','[SyntaxError]','unhandledRejection','ReferenceError [Error]','TypeError [Error]')),s[-1200:])
    check(all('ℹ '+k+' 0' in s for k in ('skipped','cancelled','todo')),s[-800:])
    rows={line[2:].rsplit(' (',1)[0]:('FAIL' if line[0]=='✖' else 'PASS')
            for line in s.split('ℹ tests')[0].splitlines() if line.startswith(('✔ ','✖ '))}
    check(len(rows)==int(re.search(r'ℹ tests (\d+)',s)[1]),('test names',s[-800:]))
    check(sum(v=='FAIL' for v in rows.values())==s.count('AssertionError [ERR_ASSERTION]'),('unexpected red result',s[-800:]))
    return rows
def fields(r):
    return [r[k] for k in ('scenario','mode','funded','keep','three','cap','test','checks','raw','reopen','holds','events')]
def report(name,content):
    if '--export' in sys.argv:
        (src/'logs'/name).write_bytes(content.encode('utf8'))
    else:
        check((src/'logs'/name).read_bytes()==content.encode('utf8'),name)
def main():
    if not __debug__:raise RuntimeError('Assertions required')
    if (src/'SHA256SUMS.txt').exists():
        for l in (src/'SHA256SUMS.txt').read_text(encoding='utf8').splitlines():check(sha(src/l[66:])==l[:64],l[66:])
        print('Manifest OK',flush=True)
    node=['node','--test','--test-concurrency=2','--test-reporter=spec']
    py=[sys.executable,'-B']
    with tempfile.TemporaryDirectory(prefix='pulse-depth-') as name:
        w=Path(name).resolve()
        d=w/'run'
        shutil.copytree(src/'baseline',d)
        shutil.copytree(src/'original-tests',d/'tests')
        env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','SYSTEMROOT','TEMP','TMP','TMPDIR','HOME','USERPROFILE','WINDIR','LOCALAPPDATA','COMSPEC','PATHEXT')}
        env.update(PULSE_NATIVE='off',PAPER_ONLY='1',PULSE_KEEP_FIVE='0',NODE_NO_WARNINGS='1',NO_COLOR='1',PYTHONIOENCODING='utf-8',GIT_CEILING_DIRECTORIES=str(w),PULSE_TEST_ROOT=str(d/'opt'))
        print(run(['node','--version'],w,env).strip(),sys.version.split()[0],run(['git','--version'],w,env).strip(),flush=True)
        def patch(f):
            command=['git','-c','core.autocrlf=false','apply','--whitespace=error']
            run(command+['--check',str(src/f)],d,env)
            run(command+[str(src/f)],d,env)
        patch('02-tests.diff')
        check(tree(d/'tests')==tree(src/'tests'),'tests diff mismatch')
        def focused(red):
            names=matrix(run(node+['tests/'+k+'.test.mjs' for k in ('dispute','guard-feeds','late-shadow')],d,env,red))
            print('focused','before' if red else 'after',len(names),dict(collections.Counter(names.values())),flush=True)
            return names
        red=focused(True)
        check(len(red)==103 and sum(v=='FAIL' for v in red.values())==96,'red assertions')
        patch('01-candidate.diff')
        check(tree(src/'candidate')=={k:v for k,v in tree(d).items()if not k.startswith('tests/')},'source diff mismatch')
        print('Both patches reconstructed byte for byte',flush=True)
        green=focused(False)
        check(red.keys()==green.keys() and set(green.values())=={'PASS'},'same cases')
        out=w/'focus.csv'
        with out.open('w',encoding='utf8',newline='') as f:
            writer=csv.writer(f,lineterminator='\n')
            writer.writerow(['name','baseline','candidate'])
            for k in sorted(red):writer.writerow([k,red[k],green[k]])
        report('focus.csv',out.read_text(encoding='utf8'))
        for f in csv.DictReader((src/'files.csv').read_text(encoding='utf8').splitlines()):
            path=f['path']
            prior=(src/'original-tests'/path[6:]) if path.startswith('tests/') else src/'baseline'/path
            check((sha(prior) if prior.exists() else '-')==f['baseline'] and sha(d/path)==f['candidate'],path)
            if path.endswith('.mjs'):run(['node','--check',path],d,env)
            if path.endswith('.py'):compile((d/path).read_bytes(),path,'exec')
        summaries=[]
        for tag in ('baseline','candidate'):
            focusOut=w/(tag+'-guard.json')
            guard=run(py+['tests/guard-e2e.py',tag,str(focusOut)],src,env,tag=='baseline')
            check(guard.rstrip().endswith('RUNS 79 FAIL '+('44' if tag=='baseline' else '0')),guard[-700:])
            print(tag,'guard',guard.strip().splitlines()[-1],flush=True)
            report(tag+'-guard.txt',guard)
            cases=json.loads(focusOut.read_bytes())
            summaries.append(cases)
            check(len(cases)==79 and len({c['name'] for c in cases})==79,'guard matrix')
            # Full evidence is kept from the exported run. Compare claims,
            # not OS-specific timing or scheduling of test child processes.
            if '--export' in sys.argv:report(focusOut.name,focusOut.read_text(encoding='utf8'))
            before=tag=='baseline'
            cli=run(py+['tests/check-shadow.py',tag,str(focusOut)],src,env,before)
            check(('missing shadow-only report' if before else 'PASS read-only shadow summary') in cli,cli)

            out=w/(tag+'-e2e.json')
            s=run(py+['recovery.py',tag,str(out)],src,env)
            check(s.rstrip().endswith('RUNS 52 FAIL 0'),s[-800:])
            if '--export' in sys.argv:report(out.name,out.read_text(encoding='utf8'))
            report(tag+'-e2e.txt',s)
            print(tag,'recovery',s.strip().splitlines()[-1],flush=True)
            clocks=w/(tag+'-delay.json')
            run(py+['clock-study.py',tag,str(clocks)],src,env)
            report(clocks.name,clocks.read_text(encoding='utf8'))
        check((w/'baseline-delay.json').read_bytes()==(w/'candidate-delay.json').read_bytes(),'changed clock outcomes')
        print('Same financial results at all six delivery delays, 1392 decisions',flush=True)
        check([c['name']for c in summaries[0]]==[c['name']for c in summaries[1]],'guard names')
        match=0
        for old,new in zip(*summaries):
            if new['name'].startswith(('shadow ','control ')):
                first,second=[c['data']['row'].copy() for c in (old,new)]
                for row in (first,second):
                    detail=json.loads(row['detail'])
                    detail['tr'].pop('witness',None)
                    detail['tr'].get('lateBook',{}).pop('shadow',None)
                    row['detail']=detail
                check(first==second,'financial parity '+new['name'])
                match+=1
        check(match==26,'shadow parity count')
        print('26 identical main ledger outcomes; shadow report is read-only',flush=True)
        depth=w/'depth.json'
        old=run(py+['depth-live.py','candidate',str(depth)],src,env)
        check(old.rstrip().endswith('RUNS 52 FAIL 0'),old[-800:])
        report('previous-depth.txt',old)
        print('Previous depth suite',old.strip().splitlines()[-1],flush=True)
        suite=matrix(run(node+sorted('tests/'+x.name for x in (d/'tests').glob('*.test.mjs')),d,env))
        check(len(suite)==616 and set(suite.values())=={'PASS'},len(suite))
        report('node-tests.txt',''.join('PASS '+k+'\n' for k in sorted(suite)))
        python=[]
        for script in ('follow-adapter.py','p0-adapter.py','test_five_adapter.py'):
            s=run(py+['tests/'+script],d,env)
            cases=[l.split()[0] for l in s.splitlines() if l.startswith('test_') and l.endswith(' ... ok')]
            check(len(cases)==int(re.search(r'Ran (\d+) test',s)[1]),s[-800:])
            python.extend(script+' '+k for k in cases)
        check(len(python)==8,len(python))
        report('python-tests.txt',''.join('PASS '+k+'\n' for k in sorted(python)))
        stock=['opt/pulse-ab/test.mjs','opt/pulse-five/test.mjs']+['opt/zerbit-competition/'+s+'.mjs' for s in ('test','nex-v2-test','common-test')]
        raw=run(node+stock,d,env)
        check('ℹ pass 12' in raw and 'ℹ fail 0' in raw,raw[-800:])
        print('Regression + new cases: Node',len(suite),'Python',len(python),'stock 12',flush=True)
        rules=json.loads(run(['node',str(src/'compare-rules.mjs'),str(src/'baseline/opt'),str(d/'opt')],w,env))
        check(rules['total']==129600 and rules['profileCheck']=='equal',rules)
        print('Rules compared',rules['total'],flush=True)
        supplied=run(py+[str(src/'run-supplied.py')],w,env)
        left,right=supplied.split('\ncandidate\n',1)
        for k in ('off_tick','cap_or_depth','depth_consumed'):
            for lines in (left,right):
                check(any(l.startswith(k) and "'unknown'" in l and 'hold: 21.0001' in l for l in lines.splitlines()),k)
        check(left.split('baseline\n',1)[1].splitlines()==right.splitlines(),'supplied outcomes changed')
        windows=run(['node',str(src/'window-rules.mjs'),str(src/'baseline/opt'),str(d/'opt')],w,env)
        check(json.loads(windows)==dict(n=24192,orders=744,identical=True),windows)
        print('Five usage decisions',windows.strip(),flush=True)
        report('window-rules.json',windows)
        report('matrix.json',json.dumps(rules,indent=2)+'\n')
        report('supplied.txt',supplied)
        replay=run(py+[str(src/'replay-five.py')],w,env)
        check('RUNS 20' in replay,replay[-500:])
        report('off-tick.txt',replay)
        print('Supplied direct + e2e; 20 off_tick regression cases OK',flush=True)
        check(tree(src/'candidate/opt')==tree(d/'opt'),'sources changed')
        print('PASS',flush=True)
if __name__=='__main__':main()
