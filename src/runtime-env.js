import nodeFs from 'node:fs';
import path from 'node:path';
import {spawnSync as nodeSpawnSync} from 'node:child_process';

export const DEFAULT_SECRET_DIR = 'C:/path/to/credentials';
export const DEFAULT_WIN_PYTHON = 'C:/Users/agungtm/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe';
export const DEFAULT_GROUP_SUBJECT = 'SIPALING NGODING';

export function resolveSecretDir(env = process.env, workspace = null) {
  const fromEnv = typeof env?.BOT_WA_SECRET_DIR === 'string' ? env.BOT_WA_SECRET_DIR.trim() : '';
  if (fromEnv) return fromEnv;
  const fromWs = typeof workspace?.secret_dir === 'string' ? workspace.secret_dir.trim() : '';
  return fromWs || DEFAULT_SECRET_DIR;
}

export function resolveWorkspacePath(root, env = process.env) {
  const fromEnv = typeof env?.BOT_WA_WORKSPACE_PATH === 'string' ? env.BOT_WA_WORKSPACE_PATH.trim() : '';
  return fromEnv ? path.resolve(fromEnv) : path.join(root, 'config', 'workspace.json');
}

export function resolvePython(env = process.env, platform = process.platform) {
  const fromEnv = typeof env?.BOT_WA_PYTHON === 'string' ? env.BOT_WA_PYTHON.trim() : '';
  if (fromEnv) return fromEnv;
  return platform === 'win32' ? DEFAULT_WIN_PYTHON : 'python3';
}

export function resolveGroupSubject(workspace) {
  const subject = typeof workspace?.group_subject === 'string' ? workspace.group_subject.trim() : '';
  return subject || DEFAULT_GROUP_SUBJECT;
}

/** Ensure a directory exists with owner-only access on both Windows ACLs and POSIX 0700. */
export function ensurePrivateDir(dirPath, {platform = process.platform, fs = nodeFs, spawnSync = nodeSpawnSync} = {}) {
  fs.mkdirSync(dirPath, {recursive: true, mode: 0o700});
  if (platform === 'win32') {
    const aclScript = `$p='${dirPath.replaceAll("'", "''")}'; $id=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $a=New-Object System.Security.AccessControl.DirectorySecurity; $a.SetOwner($id); $a.SetAccessRuleProtection($true,$false); $r=New-Object System.Security.AccessControl.FileSystemAccessRule($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $a.AddAccessRule($r); Set-Acl -LiteralPath $p -AclObject $a; $v=Get-Acl -LiteralPath $p; if(!$v.AreAccessRulesProtected -or @($v.Access).Count -ne 1 -or $v.Access[0].IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $id.Value){exit 1}`;
    const acl = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', aclScript], {encoding: 'utf8', windowsHide: true});
    if (acl.status !== 0) throw Error('PRIVATE_ACL_FAILED');
    return;
  }
  fs.chmodSync(dirPath, 0o700);
  const mode = fs.statSync(dirPath).mode & 0o777;
  if (mode !== 0o700) throw Error('PRIVATE_ACL_FAILED');
}
