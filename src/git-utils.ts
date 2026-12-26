import * as core from '@actions/core';
import * as exec from '@actions/exec';
import * as glob from '@actions/glob';
import path from 'path';
import os from 'os';
import fs from 'fs';
import {URL} from 'url';
import {Inputs} from './interfaces';
import {createDir} from './utils';
import {rm} from 'shelljs';

async function getRemoteObjectFormat(remoteURL: string): Promise<'sha1' | 'sha256' | undefined> {
  const version = await exec.getExecOutput('git', ['--version'], {silent: true});
  const match = /^git version (\d+)\.(\d+)/.exec(version.stdout);
  // Git before 2.41 can clone an empty SHA-256 remote as SHA-1.
  if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 41)) {
    return undefined;
  }

  const probeDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gh-pages-format-'));
  try {
    const result = await exec.getExecOutput(
      'git',
      [
        '-c',
        'protocol.version=2',
        'clone',
        '--no-local',
        '--no-checkout',
        '--depth=1',
        '--single-branch',
        '--no-tags',
        '--',
        remoteURL,
        probeDir
      ],
      {silent: true, ignoreReturnCode: true}
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `Failed to determine the deployment repository's object format: clone exited with code ${result.exitCode}`
      );
    }
    const format = (
      await exec.getExecOutput('git', ['-C', probeDir, 'rev-parse', '--show-object-format'], {
        silent: true
      })
    ).stdout.trim();
    if (format !== 'sha1' && format !== 'sha256') {
      throw new Error('Unsupported Git object format in the deployment repository');
    }
    return format;
  } finally {
    await fs.promises.rm(probeDir, {recursive: true, force: true});
  }
}

async function createBranchForce(branch: string, remoteURL: string): Promise<void> {
  const format = await getRemoteObjectFormat(remoteURL);
  await exec.exec('git', format ? ['init', `--object-format=${format}`] : ['init']);
  await exec.exec('git', ['checkout', '--orphan', branch]);
}

export function getServerUrl(): URL {
  return new URL(process.env['GITHUB_SERVER_URL'] || 'https://github.com');
}

export async function deleteExcludedAssets(destDir: string, excludeAssets: string): Promise<void> {
  if (excludeAssets === '') return;
  core.info(`[INFO] delete excluded assets`);
  const excludedAssetNames: Array<string> = excludeAssets.split(',');
  const excludedAssetPaths = ((): Array<string> => {
    const paths: Array<string> = [];
    for (const pattern of excludedAssetNames) {
      paths.push(path.join(destDir, pattern));
    }
    return paths;
  })();
  const globber = await glob.create(excludedAssetPaths.join('\n'));
  const files = await globber.glob();
  for await (const file of globber.globGenerator()) {
    core.info(`[INFO] delete ${file}`);
  }
  if (files.length > 0) {
    rm('-rf', files);
  }
  return;
}

async function copyDirContents(publishDir: string, destDir: string): Promise<void> {
  const entries = await fs.promises.readdir(publishDir);
  for (const entry of entries) {
    await fs.promises.cp(path.join(publishDir, entry), path.join(destDir, entry), {
      dereference: true,
      force: true,
      recursive: true
    });
  }
}

export async function copyAssets(
  publishDir: string,
  destDir: string,
  excludeAssets: string
): Promise<void> {
  core.info(`[INFO] prepare publishing assets`);

  if (!fs.existsSync(destDir)) {
    core.info(`[INFO] create ${destDir}`);
    await createDir(destDir);
  }

  const dotGitPath = path.join(publishDir, '.git');
  if (fs.existsSync(dotGitPath)) {
    core.info(`[INFO] delete ${dotGitPath}`);
    rm('-rf', dotGitPath);
  }

  core.info(`[INFO] copy ${publishDir} to ${destDir}`);
  await copyDirContents(publishDir, destDir);

  await deleteExcludedAssets(destDir, excludeAssets);

  return;
}

export async function setRepo(inps: Inputs, remoteURL: string, workDir: string): Promise<void> {
  const publishDir = path.isAbsolute(inps.PublishDir)
    ? inps.PublishDir
    : path.join(`${process.env.GITHUB_WORKSPACE}`, inps.PublishDir);

  if (path.isAbsolute(inps.DestinationDir)) {
    throw new Error('destination_dir should be a relative path');
  }
  const destDir = ((): string => {
    if (inps.DestinationDir === '') {
      return workDir;
    } else {
      return path.join(workDir, inps.DestinationDir);
    }
  })();

  core.info(`[INFO] ForceOrphan: ${inps.ForceOrphan}`);
  if (inps.ForceOrphan) {
    await createDir(destDir);
    core.info(`[INFO] chdir ${workDir}`);
    process.chdir(workDir);
    await createBranchForce(inps.PublishBranch, remoteURL);
    await copyAssets(publishDir, destDir, inps.ExcludeAssets);
    return;
  }

  // Only a successful remote query with no matching branch means first deployment.
  const remoteExitCode = await exec.exec(
    'git',
    ['ls-remote', '--exit-code', '--heads', remoteURL, `refs/heads/${inps.PublishBranch}`],
    {ignoreReturnCode: true}
  );
  if (remoteExitCode === 2) {
    core.info(`[INFO] first deployment, create new branch ${inps.PublishBranch}`);
    await createDir(destDir);
    core.info(`[INFO] chdir ${workDir}`);
    process.chdir(workDir);
    await createBranchForce(inps.PublishBranch, remoteURL);
    await copyAssets(publishDir, destDir, inps.ExcludeAssets);
    return;
  }
  if (remoteExitCode !== 0) {
    throw new Error(
      `Failed to query remote branch ${inps.PublishBranch}: exit code ${remoteExitCode}`
    );
  }

  await exec.exec('git', [
    'clone',
    '--depth=1',
    '--single-branch',
    '--branch',
    inps.PublishBranch,
    remoteURL,
    workDir
  ]);
  const head = await exec.getExecOutput('git', ['-C', workDir, 'symbolic-ref', '-q', 'HEAD'], {
    silent: true,
    ignoreReturnCode: true
  });
  // If the branch disappeared after ls-remote, clone may have checked out a same-name tag.
  if (head.exitCode !== 0 || head.stdout.trim() !== `refs/heads/${inps.PublishBranch}`) {
    throw new Error(`Clone did not check out the remote branch ${inps.PublishBranch}`);
  }
  await createDir(destDir);

  if (inps.KeepFiles) {
    core.info('[INFO] Keep existing files');
  } else {
    core.info(`[INFO] clean up ${destDir}`);
    core.info(`[INFO] chdir ${destDir}`);
    process.chdir(destDir);
    await exec.exec('git', ['rm', '-r', '--ignore-unmatch', '*']);
  }

  core.info(`[INFO] chdir ${workDir}`);
  process.chdir(workDir);
  await copyAssets(publishDir, destDir, inps.ExcludeAssets);
}

export function getUserName(userName: string): string {
  if (userName) {
    return userName;
  } else {
    return `${process.env.GITHUB_ACTOR}`;
  }
}

export function getUserEmail(userEmail: string): string {
  if (userEmail) {
    return userEmail;
  } else {
    return `${process.env.GITHUB_ACTOR}@users.noreply.github.com`;
  }
}

export async function setCommitAuthor(userName: string, userEmail: string): Promise<void> {
  if (userName && !userEmail) {
    throw new Error('user_email is undefined');
  }
  if (!userName && userEmail) {
    throw new Error('user_name is undefined');
  }
  await exec.exec('git', ['config', 'user.name', getUserName(userName)]);
  await exec.exec('git', ['config', 'user.email', getUserEmail(userEmail)]);
}

export function getCommitMessage(
  msg: string,
  fullMsg: string,
  extRepo: string,
  baseRepo: string,
  hash: string
): string {
  const msgHash = ((): string => {
    if (extRepo) {
      return `${baseRepo}@${hash}`;
    } else {
      return hash;
    }
  })();

  const subject = ((): string => {
    if (fullMsg) {
      return fullMsg;
    } else if (msg) {
      return `${msg} ${msgHash}`;
    } else {
      return `deploy: ${msgHash}`;
    }
  })();

  return subject;
}

export async function commit(allowEmptyCommit: boolean, msg: string): Promise<void> {
  try {
    if (allowEmptyCommit) {
      await exec.exec('git', ['commit', '--allow-empty', '-m', `${msg}`]);
    } else {
      await exec.exec('git', ['commit', '-m', `${msg}`]);
    }
  } catch (error) {
    if (error instanceof Error) {
      core.info('[INFO] skip commit');
      core.debug(`[INFO] skip commit ${error.message}`);
    } else {
      throw new Error('unexpected error', {cause: error});
    }
  }
}

export async function push(branch: string, forceOrphan: boolean): Promise<void> {
  if (forceOrphan) {
    await exec.exec('git', ['push', 'origin', '--force', branch]);
  } else {
    await exec.exec('git', ['push', 'origin', branch]);
  }
}

export async function pushTag(tagName: string, tagMessage: string): Promise<void> {
  if (tagName === '') {
    return;
  }

  const msg = tagMessage || `Deployment ${tagName}`;

  await exec.exec('git', ['tag', '-a', `${tagName}`, '-m', `${msg}`]);
  await exec.exec('git', ['push', 'origin', `${tagName}`]);
}
