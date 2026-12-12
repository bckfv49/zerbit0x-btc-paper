import fs from 'node:fs/promises';
import {execFile as callback} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';

const execFile = promisify(callback);
const base = path.resolve('work/github-audit');
const {items} = JSON.parse(await fs.readFile(path.join(base, 'search-api.json'), 'utf8'));
const gitEnv = {...process.env, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'NUL', GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never', GIT_LFS_SKIP_SMUDGE:'1'};
async function git(args) {
  return (await execFile('git', ['-c', 'core.hooksPath=NUL', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', ...args], {env:gitEnv, timeout:90000, maxBuffer:4*1024*1024})).stdout.trim();
}
const mirrors = path.join(base, 'git');
await fs.mkdir(mirrors, {recursive:true});
let index = 0;
await Promise.all(Array.from({length:6}, async () => {
  while (index < items.length) {
    const repo = items[index++];
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.full_name)) throw Error('Invalid public repository name');
    const dir = path.join(mirrors, `${repo.id}.git`);
    let commit, error;
    for (let attempt=0; attempt<3 && !commit; attempt++) {
      try {
        commit = await git(['--git-dir',dir,'rev-parse','--verify','HEAD']);
      } catch {
        try {
          await git(['clone','--bare','--depth=1','--no-tags','--single-branch','--branch',repo.default_branch,'--',`https://github.com/${repo.full_name}.git`,dir]);
          commit = await git(['--git-dir',dir,'rev-parse','--verify','HEAD']);
        } catch (e) { error = (e.stderr || e.message).split(/\r?\n/).slice(-3).join(' ').trim(); }
      }
    }
    const status = commit ? 'ok' : repo.size === 0 && /remote branch.*not found|empty repository|does not have any commits/i.test(error) ? 'empty' : 'error';
    await fs.writeFile(path.join(mirrors, `${repo.id}.json`), JSON.stringify({status,commit,error:commit?undefined:error}));
    console.log(status, repo.full_name, commit?.slice(0,12) ?? error);
  }
}));
