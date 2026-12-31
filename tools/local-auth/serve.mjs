import 'dotenv/config';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = 5179;
const dir = path.dirname(fileURLToPath(import.meta.url));
const supabaseUrl = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !anonKey) {
  console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in .env');
  process.exit(1);
}

const html = await readFile(path.join(dir, 'index.html'));

createServer((req, res) => {
  if (req.url === '/config') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ supabaseUrl, anonKey }));
    return;
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
}).listen(port, '127.0.0.1', () => {
  console.log(`Local token page: http://127.0.0.1:${port}`);
});
