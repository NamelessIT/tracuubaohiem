import { mkdir, rename, writeFile, unlink, appendFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES', 'EMFILE', 'ENFILE']);

// On Windows, rename() onto an existing file fails transiently with EPERM/EBUSY
// when the target is briefly locked (OS, antivirus, or a just-released handle).
// Retry with backoff so a burst of writes never surfaces a 500 or loses data.
export async function renameWithRetry(from, to, attempts = 10) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (!TRANSIENT_FS_ERRORS.has(error.code) || attempt === attempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
    }
  }
}

// Write JSON via a unique temp file + atomic rename so a crash mid-write can
// never leave a partially written data file.
export async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tempFile, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    await renameWithRetry(tempFile, filePath);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

// Append a single line (used for the append-only audit log / file logger).
export async function appendLine(filePath, line) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await appendFile(filePath, `${line}\n`, 'utf8');
}
