'use strict';
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Only the OS-managed writer lock lives in SQLite. Project data stays in portable JSON.
// A process exit releases the lock. Retain the handle even while waiting on an unreferenced promise.
const heldWriterLocks = new Set();
async function exclusive(directory, name, action, { waitMs = 0, code = 'BATCH_BUSY' } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const deadline = Date.now() + waitMs;
  const db = new DatabaseSync(path.join(directory, name));
  try {
    for (;;) {
      try { db.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if (error.errcode !== 5 && error.errcode !== 6) throw error;
        if (Date.now() >= deadline) throw Object.assign(Error('其他窗口或进程正在操作此目录，请稍后重试。'), { code });
        await delay(30 + Math.floor(Math.random() * 30));
      }
    }
    heldWriterLocks.add(db);
    return await action();
  } finally {
    db.close();
    heldWriterLocks.delete(db);
  }
}
module.exports = { exclusive };
