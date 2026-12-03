// Stub for Node's `worker_threads` builtin. FlexSearch's bundle references it
// only for its optional worker mode, which the core never uses (synchronous
// search). Loading it is a no-op with a throwing Worker.

module.exports = {
  Worker: class Worker {
    constructor() {
      throw new Error('worker_threads is not available in the Bare runtime')
    }
  },
  isMainThread: true,
  parentPort: null,
  workerData: null
}
