import {execFile} from 'node:child_process';
import {normalize, sep} from 'node:path';
import {promisify} from 'node:util';
import {patchCoordinates} from '@mattbusel/throng-review/coordinates';

const git = promisify(execFile);
type Range = [number, number];

export async function stagedLines(file: string, cwd = process.cwd()): Promise<Range[] | null> {
  try {
    const {stdout} = await git(
      'git',
      [
        '--literal-pathspecs',
        'diff',
        '--cached',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '--numstat',
        '-z',
        '-U0',
        '--',
        file
      ],
      {cwd, maxBuffer: 1024 * 1024}
    );
    return parseStagedLines(file, stdout);
  } catch {
    // Reporting must not block publishing if the patch exceeds the buffer.
    return null;
  }
}

export function parseStagedLines(file: string, stdout: string): Range[] | null {
  if (!stdout) return [];
  const [stat, separator, patch] = stdout.split('\0');
  // -z preserves literal tabs in names. Only the first two tabs are delimiters.
  const [count, , ...name] = stat.split('\t');
  const expected = normalize(file).split(sep).join('/');
  if (name.join('\t') !== expected || separator !== '' || !patch || !/^\d+$/.test(count))
    return null;
  const ranges: Range[] = [];
  let seen = 0;
  for (const row of patchCoordinates(patch)) {
    if (row.type !== 'added') continue;
    const last = ranges.at(-1);
    if (last && last[1] + 1 === row.newLine) last[1] = row.newLine;
    else ranges.push([row.newLine, row.newLine]);
    if (ranges.length > 500) return null;
    seen++;
  }
  return seen === Number(count) ? ranges : null;
}
