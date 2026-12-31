import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const MAGIC = Buffer.from('arena1');
const [mode, input, output] = process.argv.slice(2);
const secret = process.env.BACKUP_ENCRYPTION_KEY;

if (!secret) {
  throw new Error('Missing BACKUP_ENCRYPTION_KEY');
}
if ((mode !== 'encrypt' && mode !== 'decrypt') || !input || !output) {
  throw new Error('Usage: node tools/backup/crypt.mjs encrypt|decrypt <in> <out>');
}

const raw = readFileSync(input);

if (mode === 'encrypt') {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(secret, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw), cipher.final()]);
  writeFileSync(output, Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), encrypted]));
} else {
  if (raw.subarray(0, MAGIC.length).compare(MAGIC) !== 0) {
    throw new Error('Not an arena backup');
  }
  let offset = MAGIC.length;
  const salt = raw.subarray(offset, offset + 16);
  offset += 16;
  const iv = raw.subarray(offset, offset + 12);
  offset += 12;
  const tag = raw.subarray(offset, offset + 16);
  offset += 16;
  const key = scryptSync(secret, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  writeFileSync(output, Buffer.concat([decipher.update(raw.subarray(offset)), decipher.final()]));
}
