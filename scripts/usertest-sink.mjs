#!/usr/bin/env node
// Dev-only sink: receives the MP4 the in-browser walkthrough exports and writes it to /tmp/najhin-usertest so ffprobe
// can verify it independently. Runs on :3010; the worker is NOT involved (keeps the production bundle clean).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const dir = '/tmp/najhin-usertest'; fs.mkdirSync(dir, { recursive: true });
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
  const u = new URL(req.url, 'http://x'); const name = (u.searchParams.get('name') ?? 'export.mp4').replace(/[^\w.-]/g, '_'); const p = path.join(dir, name);
  const ws = fs.createWriteStream(p); let bytes = 0; req.on('data', c => { bytes += c.length; }); req.pipe(ws);
  ws.on('finish', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ path: p, bytes })); });
}).listen(3010, '0.0.0.0', () => console.log('usertest sink on :3010 →', dir));
