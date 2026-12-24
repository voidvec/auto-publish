import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export function expandHome(filePath) {
  if (!filePath) return filePath;
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export async function atomicWriteFile(targetPath, content, options = {}) {
  const resolved = path.resolve(expandHome(targetPath));
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, content, {
    encoding: 'utf8',
    mode: options.mode,
  });
  await fs.rename(tmpPath, resolved);
  return resolved;
}

export async function atomicWriteJson(targetPath, data, options = {}) {
  return atomicWriteFile(targetPath, `${JSON.stringify(data, null, 2)}\n`, options);
}

export async function readJsonIfExists(filePath) {
  const resolved = path.resolve(expandHome(filePath));
  try {
    const raw = await fs.readFile(resolved, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}
