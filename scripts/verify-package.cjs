'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const { createHash } = require('node:crypto');
const { version } = require('../package.json');

assert(process.argv[2], 'Pass the build directory containing win-unpacked');
const dir = path.resolve(process.argv[2]);
const archive = path.join(dir, 'win-unpacked/resources/app.asar');
const installer = 'DirectorTheater-Setup-' + version + '-win-x64.exe';
const files = asar.listPackage(archive).map(f => f.replaceAll('\\', '/'));
for (const f of files) {
  assert(!/^\/src\/(templates|licensing|membership-|account-|entitlement-|renderer\/account-ui)/i.test(f), f);
}
assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, version);
const src = path.resolve(__dirname, '../src');
let checked = 0;
for (const name of fs.readdirSync(src, {recursive:true})) {
  const file = path.join(src, name);
  if (/^templates[\\/]/i.test(name) || !fs.statSync(file).isFile()) continue;
  assert(asar.extractFile(archive, path.join('src', name)).equals(fs.readFileSync(file)), name);
  checked++;
}
function hash(file) {
  assert(fs.statSync(file).size > 0, file);
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
const sha = hash(path.join(dir, installer));
const line = sha + '  ' + installer + '\n';
const manifest = path.join(dir, 'SHA256SUMS.txt');
if (fs.existsSync(manifest)) assert.equal(fs.readFileSync(manifest,'utf8').trim(), line.trim());
else fs.writeFileSync(manifest, line, {flag:'wx'});
console.log({version, checked, installer, sha, asarSHA256:hash(archive)});
