'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const RETRY_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);

async function renameWithRetry(from, to, maxAttempts = 6, beforeReplace) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (beforeReplace) await beforeReplace();
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      if (!RETRY_CODES.has(error?.code) || attempt === maxAttempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

async function writeFileAtomically(filePath, content, options = {}) {
  const opts = typeof options === 'string' ? { encoding: options } : (options || {});
  const encoding = opts.encoding === undefined ? 'utf8' : opts.encoding;
  const backup = Boolean(opts.backup);
  const fsync = opts.fsync !== false;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle = null;
  try {
    handle = await fs.open(tempPath, 'w');
    if (Buffer.isBuffer(content)) {
      await handle.writeFile(content);
    } else {
      await handle.writeFile(String(content ?? ''), encoding || 'utf8');
    }
    if (fsync) {
      await handle.sync().catch(() => {});
    }
    await handle.close();
    handle = null;
    if (backup) {
      await fs.copyFile(filePath, `${filePath}.bak`).catch((err) => {
        if (err?.code !== 'ENOENT') throw err;
      });
    }
    await renameWithRetry(tempPath, filePath, 6, opts.beforeReplace);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

module.exports = { writeFileAtomically, renameWithRetry };
