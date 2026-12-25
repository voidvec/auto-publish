import fs from 'node:fs/promises';
import path from 'node:path';
import { PolicyBlockedError } from './errors.mjs';

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function isInsideRoot(realTarget, realRoot) {
  const normTarget =
    process.platform === 'win32' || process.platform === 'darwin'
      ? realTarget.toLowerCase()
      : realTarget;
  const normRoot =
    process.platform === 'win32' || process.platform === 'darwin'
      ? realRoot.toLowerCase()
      : realRoot;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

/**
 * Enforce directory sandbox using `fs.realpath()` to prevent `../` traversal and symlink escape.
 */
export async function assertPathWithinRoots(targetPath, allowedRoots = []) {
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) {
    throw new PolicyBlockedError('安全沙箱阻断：未配置任何允许访问的内容根目录（sources.json）', [
      { level: 'ERROR', code: 'SANDBOX_NO_ROOTS', field: 'markdownPath', message: '缺少已注册的内容根目录白名单' },
    ]);
  }
  const realTarget = await fs.realpath(path.resolve(targetPath));
  for (const root of allowedRoots) {
    try {
      const realRoot = await fs.realpath(path.resolve(root));
      if (isInsideRoot(realTarget, realRoot)) {
        return { realTarget, realRoot };
      }
    } catch {
      // Skip non-existent configured root
    }
  }
  throw new PolicyBlockedError(
    `安全沙箱阻断：文件不在已注册的只读内容目录内（${path.basename(targetPath)}）`,
    [
      {
        level: 'ERROR',
        code: 'PATH_OUTSIDE_SANDBOX',
        field: 'markdownPath',
        message: '禁止读取未授权目录或通过符号链接越权访问本地文件',
      },
    ]
  );
}

/**
 * Detect real image format from file header magic bytes.
 */
export function detectImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'webp';
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  return null;
}

/**
 * Validate a local image path against optional sandbox roots, extension whitelist, and magic bytes.
 */
export async function assertSafeImageFile(imagePath, allowedRoots = null) {
  const ext = path.extname(String(imagePath || '')).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new PolicyBlockedError(`图片格式不在白名单内：${ext || '(无扩展名)'}`, [
      { level: 'ERROR', code: 'IMAGE_EXT_BLOCKED', field: 'images', message: `仅允许 ${[...ALLOWED_IMAGE_EXTS].join(', ')}` },
    ]);
  }
  let resolved = path.resolve(imagePath);
  if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
    const check = await assertPathWithinRoots(resolved, allowedRoots);
    resolved = check.realTarget;
  }
  const fh = await fs.open(resolved, 'r');
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await fh.read(header, 0, 16, 0);
    const magic = detectImageMagic(header.subarray(0, bytesRead));
    if (!magic) {
      throw new PolicyBlockedError(`图片魔数校验失败，拒绝读取疑似非图片文件：${path.basename(resolved)}`, [
        { level: 'ERROR', code: 'IMAGE_MAGIC_INVALID', field: 'images', message: '文件头不符合 PNG/JPEG/WEBP/GIF 魔数签名' },
      ]);
    }
    return { realPath: resolved, format: magic };
  } finally {
    await fh.close();
  }
}
