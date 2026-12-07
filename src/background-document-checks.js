'use strict';
const { Worker } = require('node:worker_threads');
const crypto = require('node:crypto');
const path = require('node:path');

const WORKER_SCRIPT = `
  const { workerData, parentPort } = require('node:worker_threads');
  const checks = require(workerData.modulePath);
  parentPort.on('message', (task) => {
    try {
      const fn = task.kind === 'script' ? checks.validateLocalScript : checks.validateStoryboard;
      parentPort.postMessage({ id: task.id, ok: true, value: fn(...task.args) });
    } catch (error) {
      parentPort.postMessage({ id: task.id, ok: false, message: error?.message || String(error) });
    }
  });
`;

function createBackgroundDocumentChecks() {
  const slots = new Map();
  const pending = new Map();
  const cache = new Map();
  let poolWorker = null;
  let nextId = 1;
  let closed = false;

  function superseded() {
    const error = new Error('检查已由新内容替代。');
    error.code = 'CHECK_SUPERSEDED';
    return error;
  }

  function ensureWorker() {
    if (poolWorker) return poolWorker;
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      workerData: { modulePath: path.join(__dirname, 'document-checks.js') },
      resourceLimits: { maxOldGenerationSizeMb: 256 }
    });
    worker.unref();
    worker.on('message', (message) => {
      const job = pending.get(message.id);
      if (!job) return;
      if (message.ok) job.finish(null, message.value);
      else job.finish(new Error(message.message));
    });
    worker.on('error', (error) => {
      if (poolWorker === worker) poolWorker = null;
      for (const job of [...pending.values()]) {
        if (job.worker === worker) job.finish(error);
      }
    });
    worker.on('exit', (code) => {
      if (poolWorker === worker) poolWorker = null;
      for (const job of [...pending.values()]) {
        if (job.worker === worker) job.finish(new Error('文档检查进程提前退出：' + code));
      }
    });
    poolWorker = worker;
    return worker;
  }

  function run(kind, args, owner = 'default') {
    if (closed) return Promise.reject(superseded());
    const hash = crypto.createHash('sha256').update(kind);
    for (const value of args) {
      const encoded = JSON.stringify(value ?? '');
      hash.update(encoded.length + ':');
      hash.update(encoded);
    }
    const key = hash.digest('hex');
    if (cache.has(key)) return Promise.resolve(cache.get(key));

    const slot = owner + ':' + kind;
    const prior = slots.get(slot);
    if (prior?.key === key) return prior.promise;
    if (prior) {
      prior.finish(superseded());
      slots.delete(slot);
    }

    const id = nextId++;
    const worker = ensureWorker();
    const job = { id, worker, key, finish: null, promise: null };

    job.promise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (poolWorker === worker) poolWorker = null;
        void worker.terminate();
        finish(new Error('文档检查超过60秒，请缩小文档后重试。'));
      }, 60000);

      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pending.delete(id);
        if (slots.get(slot) === job) slots.delete(slot);
        if (error) {
          reject(error);
        } else {
          if (cache.size >= 32) cache.delete(cache.keys().next().value);
          cache.set(key, value);
          resolve(value);
        }
      }
      job.finish = finish;
    });

    pending.set(id, job);
    slots.set(slot, job);
    worker.postMessage({ id, kind, args });
    return job.promise;
  }

  function close() {
    closed = true;
    for (const job of [...pending.values()]) job.finish(superseded());
    pending.clear();
    slots.clear();
    cache.clear();
    if (poolWorker) {
      const w = poolWorker;
      poolWorker = null;
      void w.terminate();
    }
  }

  return { run, close };
}

module.exports = { createBackgroundDocumentChecks };
