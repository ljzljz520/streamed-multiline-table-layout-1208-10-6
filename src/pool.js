import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const WORKER_URL = new URL('./quote-worker.js', import.meta.url);

export class WorkerPool {
  constructor(size = 4, { workerUrl = WORKER_URL } = {}) {
    this.size = size;
    this.queue = [];
    this.workers = [];
    this.nextId = 1;
    for (let i = 0; i < size; i += 1) {
      const worker = new Worker(fileURLToPath(workerUrl));
      const slot = { worker, busy: false, current: null };
      worker.on('message', (message) => this._settle(slot, message));
      worker.on('error', (err) => this._fail(slot, err));
      this.workers.push(slot);
    }
  }

  _settle(slot, message) {
    const job = slot.current;
    slot.current = null;
    slot.busy = false;
    if (job) {
      if (message && message.ok) job.resolve(message);
      else job.reject(new Error(message ? message.error : 'worker failed without message'));
    }
    this._drain();
  }

  _fail(slot, err) {
    const job = slot.current;
    slot.current = null;
    slot.busy = false;
    if (job) job.reject(err);
    this._drain();
  }

  _drain() {
    for (const slot of this.workers) {
      if (slot.busy || this.queue.length === 0) continue;
      const job = this.queue.shift();
      slot.busy = true;
      slot.current = job;
      slot.worker.postMessage(job.task);
    }
  }

  run(text) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task: { id: this.nextId++, text }, resolve, reject });
      this._drain();
    });
  }

  map(texts) {
    return Promise.all(texts.map((text) => this.run(text)));
  }

  async destroy() {
    await Promise.all(this.workers.map((slot) => slot.worker.terminate()));
    this.workers.length = 0;
    this.queue.length = 0;
  }
}
