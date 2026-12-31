'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createLocalSecrets } = require('../src/local-secrets');
const root = path.resolve(__dirname, '..');

test('local-secrets keeps API keys out of project files and restores them only locally', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-secrets-'));
  try {
    const safeStorage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from('ENC:' + text), decryptString: buf => buf.toString().slice(4) };
    const secrets = createLocalSecrets({ userData: () => path.join(tmp, 'user'), safeStorage });
    const project = { projectPath: path.join(tmp, 'project'), aiRunner: { apiKey: 'sk-secret-active-123456' }, aiProfiles: {} };
    await secrets.saveProjectSecrets(project);
    const stripped = secrets.stripProjectSecrets(project);
    assert.doesNotMatch(JSON.stringify(stripped), /sk-secret/);
    const reopened = JSON.parse(JSON.stringify(stripped));
    await secrets.hydrateProjectSecrets(reopened);
    assert.equal(reopened.aiRunner.apiKey, 'sk-secret-active-123456');
  } finally { await fs.rm(tmp, { recursive: true, force: true }); }
});

test('source contains no membership, account, activation, or license entry points', async () => {
  const files = ['src/main.js', 'src/preload.js', 'src/renderer/app.js', 'src/renderer/index.html', 'package.json', 'website/site.js', 'website/config.js', 'website/index.html', 'website/pricing.html'];
  const text = (await Promise.all(files.map(file => fs.readFile(path.join(root, file), 'utf8')))).join('\n');
  for (const pattern of [/membership/i, /account-ui|account:|entitlement-core|auth\.html|account\.html|admin\.html/i, /account-service/i, /\.dtlicense/i, /activation\.md/i, /会员与授权/, /购买会员/, /管理员发证/]) assert.doesNotMatch(text, pattern);
  assert.match(text, /本地工作台/);
});

test('index.html enforces strict script-src self CSP with zero inline scripts', async () => {
  const html = await fs.readFile(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/i);
  assert.match(html, /script-src\s+'self'/i);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html));
});
