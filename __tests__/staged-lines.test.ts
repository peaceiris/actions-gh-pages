import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseStagedLines, stagedLines} from '../src/staged-lines';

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
    expect(await stagedLines(`./${file}`, cwd)).toEqual([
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

test('preserves a literal tab in a NUL-terminated numstat path', () => {
  // Use a raw Git record so this also runs on filesystems that forbid tabs.
  const file = 'tab\tpage.html';
  const report = `1\t0\t${file}\0\0@@ -0,0 +1 @@\n+new\n`;
  expect(parseStagedLines(file, report)).toEqual([[1, 1]]);
  expect(parseStagedLines('tab', report)).toBeNull();
});
