import fs from 'node:fs';
import path from 'node:path';

export function writePublishReportAtomic(projectRoot, report, { maxRetries = 5, renameFn = fs.renameSync } = {}) {
  const outPath = path.join(projectRoot, 'dist', 'reports', 'publish.json');
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.publish.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  let attempt = 0;
  while (true) {
    try { renameFn(tmpPath, outPath); return outPath; }
    catch (err) {
      const retryable = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
      if (!retryable || attempt >= maxRetries) { try { fs.unlinkSync(tmpPath); } catch {} throw err; }
      attempt += 1;
    }
  }
}
