#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const runId = process.env.DIRECTOR_THEATER_VERIFY_RUN || new Date().toISOString().replace(/[.:]/g, '-');
const evidenceDir = path.join(root, 'work', 'pstack-evidence', runId);
const userData = path.join(evidenceDir, 'user-data');
const pidFile = path.join(evidenceDir, 'electron.pid');
const mode = process.argv[2] || '--doctor';
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(runId) ||
    (['--launch','--cleanup'].includes(mode) && !process.env.DIRECTOR_THEATER_VERIFY_RUN)) {
  throw Error('Set DIRECTOR_THEATER_VERIFY_RUN to a unique ID (letters, digits, _ or -)');
}
function ensureEvidence() { fs.mkdirSync(evidenceDir, { recursive: true }); fs.writeFileSync(path.join(evidenceDir, 'run.json'), JSON.stringify({ runId, evidenceDir, userData, mode, startedAt: new Date().toISOString() }, null, 2)); }
function run(command, args) { const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell: false }); process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || ''); if (result.status !== 0) process.exit(result.status || 1); }
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
if (mode === '--ui') {
  run(electron, ['scripts/verify-electron.cjs']);
} else if (mode === '--doctor') {
  ensureEvidence();
  const pkg = require('../package.json');
  fs.writeFileSync(path.join(evidenceDir, 'doctor.json'), JSON.stringify({
    app: pkg.name, version: pkg.version, node: process.version, cwd: root,
    checkedAt: new Date().toISOString()
  }, null, 2));
  fs.accessSync(electron);
  run(process.execPath, ['scripts/check-all.cjs']);
} else if (mode === '--launch') {
  fs.accessSync(electron);
  if (fs.existsSync(userData) || fs.existsSync(pidFile)) throw Error('Run ID already used');
  ensureEvidence();
  fs.mkdirSync(userData);
  const log = name => fs.openSync(path.join(evidenceDir, name), 'a');
  const child = spawn(electron, ['.', '--dt-qa=' + runId], {
    cwd: root, env: { ...process.env, DIRECTOR_THEATER_QA_USER_DATA: userData },
    detached: true, stdio: ['ignore', log('stdout.log'), log('stderr.log')], windowsHide: true
  });
  if (!child.pid) throw Error('Electron failed to start');
  fs.writeFileSync(pidFile, String(child.pid), { flag: 'wx' });
  child.unref();
  console.log({ pid: child.pid, evidenceDir });
} else if (mode === '--cleanup') {
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid PID');
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference='Stop'",
    "$p=Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "'",
    "if (!$p) {exit 0}",
    "if ($p.ExecutablePath -ne '" + electron.replaceAll("'", "''") + "' -or ($p.CommandLine -split '\\s+') -notcontains '--dt-qa=" + runId + "') {throw 'Unexpected process'}",
    "Stop-Process -Id $p.ProcessId -Force"
  ].join('; ')]);
  fs.writeFileSync(path.join(evidenceDir, 'cleanup.json'), JSON.stringify({ pid, cleanedAt: new Date().toISOString() }));
} else throw Error('Use --doctor, --ui, --launch or --cleanup');
