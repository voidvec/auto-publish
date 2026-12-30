import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) { if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms); }

export function writePublishReportAtomic(projectRoot, report, { maxRetries = 5, baseDelayMs = 40, renameFn = fs.renameSync } = {}) {
  const outPath = path.join(projectRoot, 'dist', 'reports', 'publish.json');
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.publish.${process.pid}.${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, `${JSON.stringify(report, null, 2)}\n`, undefined, 'utf8');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  let attempt = 0;
  while (true) {
    try { renameFn(tmpPath, outPath); return outPath; }
    catch (err) {
      const retryable = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
      if (!retryable || attempt >= maxRetries) { try { fs.unlinkSync(tmpPath); } catch {} throw err; }
      attempt += 1;
      sleepSync(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
}
