import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stagedLines} from '../src/staged-lines';

test('reports the index, not unstaged edits, on initial and incremental deployments', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pages-lines-'));
  const git = (...args: string[]): Buffer => execFileSync('git', args, {cwd});
  const file = 'generated page.html';
  try {
    git('init', '-q');
    writeFileSync(join(cwd, file), 'one\ntwo\nthree\n');
    git('add', '.');
    expect(await stagedLines(file, cwd)).toEqual([[1, 3]]);
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'base'
    );
    expect(await stagedLines(file, cwd)).toEqual([]);
    writeFileSync(join(cwd, file), 'new\ntwo\nend\nextra\n');
    writeFileSync(join(cwd, 'binary'), Buffer.from([0, 1, 2]));
    git('add', '.');
    writeFileSync(join(cwd, file), 'unpublished');
    expect(await stagedLines(file, cwd)).toEqual([
      [1, 1],
      [3, 4]
    ]);
    expect(await stagedLines('binary', cwd)).toBeNull();
    expect(await stagedLines('*.html', cwd)).toEqual([]);
    expect(await stagedLines('.', cwd)).toBeNull();
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
});
