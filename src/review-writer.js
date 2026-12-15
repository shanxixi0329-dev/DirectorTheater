'use strict';
const { Worker } = require('node:worker_threads');

// Opening SQLite and acquiring the OS lock are synchronous, including over SMB.
// Keep both and the protected transaction on the same thread, off the UI process.
const program = `
  const { parentPort,workerData } = require('node:worker_threads');
  const review = require(workerData).createReviewService();
  parentPort.on('message',async ({id,projectPath,input})=>{
    try {
      const result = await review.act({projectPath},input);
      parentPort.postMessage({id,result});
    } catch (e) { parentPort.postMessage({id,error:e.message || String(e)}); }
  });
`;
function createReviewWriter() {
  const pending = new Map();
  let thread, sequence = 0;
  function start() {
    const worker = new Worker(program,{eval:true,workerData:require.resolve('./review-service')});
    worker.on('message',({id,result,error})=>{
      const task=pending.get(id);
      if (!task) return;
      pending.delete(id);
      if (!pending.size) worker.unref();
      if (error) task.reject(Error(error));
      else task.resolve(result);
    });
    function failed(error) {
      if (worker!==thread) return;
      thread=null;
      for (const task of pending.values()) task.reject(error);
      pending.clear();
    }
    worker.once('error',failed);
    worker.once('exit',()=>failed(Error('审片保存进程已退出，请刷新记录后再重试。')));
    return worker;
  }
  function act({projectPath},input) {
    return new Promise((resolve,reject)=>{
      thread ||= start();
      const id=++sequence;
      thread.postMessage({id,projectPath,input});
      thread.ref();
      pending.set(id,{resolve,reject});
    });
  }
  return {act,isBusy:()=>pending.size>0};
}
module.exports={createReviewWriter};
