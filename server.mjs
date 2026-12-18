// 依存パッケージなしの静的ファイルサーバー + ボーカル分離 API。
// マイク入力（getUserMedia / AudioWorklet）は localhost か https でしか動かないため、
// アプリは必ずこのサーバー経由で開く。
//
// POST /api/separate        : WAV を受け取り、ボーカルと伴奏に分離して保存する
// GET  /api/stems/<id>/<名> : 分離した WAV を返す（vocals.wav / instrumental.wav）
// GET  /api/separation      : 分離機能が利用できるか
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';

const root = resolve(process.cwd());
const port = Number(process.env.PORT) || 5173;
const host = process.env.HOST || '127.0.0.1';

const venvPython = join(root, '.venv-demucs', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const separatorScript = join(root, 'tools', 'separate.py');
const maxBodyBytes = 300 * 1024 * 1024;
const separationTimeoutMs = 30 * 60 * 1000;
const maxStoredStems = 5;

// 分離結果の保存先。サーバー再起動時に消す（元の音源はアプリ側にある）
const stemsRoot = join(tmpdir(), 'voice-trader-stems');
await rm(stemsRoot, { recursive: true, force: true });
await mkdir(stemsRoot, { recursive: true });

let separationBusy = false;

// ハモリ分離（リード／ハモリ）用
const harmonyScript = join(root, 'tools', 'harmony.py');
const harmonyModelDir = join(root, 'models', 'mel-band-roformer');
const harmonyRoot = join(tmpdir(), 'voice-trader-harmony');
await mkdir(harmonyRoot, { recursive: true });
let harmonyBusy = false;

// 別オリジン（GitHub Pages など）から API を呼べるようにする
const corsHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

async function separationAvailable() {
  try {
    await stat(venvPython);
    await stat(separatorScript);
    return true;
  } catch {
    return false;
  }
}

async function harmonyAvailable() {
  try {
    await stat(venvPython);
    await stat(harmonyScript);
    await stat(join(harmonyModelDir, 'model.safetensors'));
    return true;
  } catch {
    return false;
  }
}

function runSeparator(inputPath, vocalsPath, instrumentalPath) {
  return runPython([separatorScript, inputPath, vocalsPath, instrumentalPath]);
}

function runHarmony(inputPath, leadPath, backingPath) {
  return runPython([harmonyScript, inputPath, leadPath, backingPath]);
}

function runPython(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(venvPython, args, { cwd: root });
    let tail = '';
    const collect = (chunk) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-4000);
      process.stdout.write(text);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('分離処理がタイムアウトしました'));
    }, separationTimeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else reject(new Error(`分離処理が失敗しました（終了コード ${code}）\n${tail.slice(-1500)}`));
    });
  });
}

async function pruneStems() {
  const entries = (await readdir(stemsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of entries.slice(0, Math.max(0, entries.length - maxStoredStems))) {
    await rm(join(stemsRoot, name), { recursive: true, force: true }).catch(() => {});
  }
}

/** リクエストボディの WAV を読む。失敗時は応答を書いて null を返す。 */
async function readAudioBody(req, res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' }).end('ファイルが大きすぎます');
      return null;
    }
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks);
  if (!input.length) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('音声データがありません');
    return null;
  }
  return input;
}

async function handleSeparate(req, res) {
  if (separationBusy) {
    res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' }).end('別の分離処理が実行中です');
    return;
  }
  if (!(await separationAvailable())) {
    res.writeHead(501, { 'content-type': 'text/plain; charset=utf-8' }).end('音源分離がセットアップされていません');
    return;
  }

  const input = await readAudioBody(req, res);
  if (!input) return;

  separationBusy = true;
  const id = `${Date.now()}-${randomUUID()}`;
  const dir = join(stemsRoot, id);
  const inputPath = join(dir, 'input.wav');
  const vocalsPath = join(dir, 'vocals.wav');
  const instrumentalPath = join(dir, 'instrumental.wav');
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(inputPath, input);
    await runSeparator(inputPath, vocalsPath, instrumentalPath);
    await rm(inputPath, { force: true });
    await pruneStems();
    const payload = JSON.stringify({
      id,
      vocals: `/api/stems/${id}/vocals.wav`,
      instrumental: `/api/stems/${id}/instrumental.wav`,
    });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(payload);
  } catch (error) {
    console.error(error);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(`分離に失敗しました: ${error.message}`);
    } else {
      res.end();
    }
  } finally {
    separationBusy = false;
  }
}

async function handleHarmony(req, res) {
  if (harmonyBusy) {
    res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' }).end('別のハモリ分離が実行中です');
    return;
  }
  if (!(await harmonyAvailable())) {
    res.writeHead(501, { 'content-type': 'text/plain; charset=utf-8' }).end('ハモリ分離がセットアップされていません');
    return;
  }

  const input = await readAudioBody(req, res);
  if (!input) return;

  harmonyBusy = true;
  const id = `${Date.now()}-${randomUUID()}`;
  const dir = join(harmonyRoot, id);
  const inputPath = join(dir, 'input.wav');
  const leadPath = join(dir, 'lead.wav');
  const backingPath = join(dir, 'backing.wav');
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(inputPath, input);
    await runHarmony(inputPath, leadPath, backingPath);
    await rm(inputPath, { force: true });
    const payload = JSON.stringify({
      id,
      lead: `/api/harmony/${id}/lead.wav`,
      backing: `/api/harmony/${id}/backing.wav`,
    });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(payload);
  } catch (error) {
    console.error(error);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(`ハモリ分離に失敗しました: ${error.message}`);
    } else {
      res.end();
    }
  } finally {
    harmonyBusy = false;
  }
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // API は CORS を許可する（Pages やトンネル経由の別オリジンから使うため）
    if (url.pathname.startsWith('/api/')) {
      for (const [key, value] of Object.entries(corsHeaders)) res.setHeader(key, value);
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
    }

    if (url.pathname === '/api/separation') {
      const available = await separationAvailable();
      const harmony = await harmonyAvailable();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ available, busy: separationBusy, model: 'htdemucs', harmonyAvailable: harmony, harmonyBusy }));
      return;
    }
    if (url.pathname === '/api/separate' && req.method === 'POST') {
      await handleSeparate(req, res);
      return;
    }
    if (url.pathname === '/api/harmony' && req.method === 'POST') {
      await handleHarmony(req, res);
      return;
    }

    const stemMatch = url.pathname.match(/^\/api\/stems\/([\w-]+)\/(vocals|instrumental)\.wav$/);
    if (stemMatch && req.method === 'GET') {
      const body = await readFile(join(stemsRoot, stemMatch[1], `${stemMatch[2]}.wav`));
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': body.length,
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }

    const harmonyMatch = url.pathname.match(/^\/api\/harmony\/([\w-]+)\/(lead|backing)\.wav$/);
    if (harmonyMatch && req.method === 'GET') {
      const body = await readFile(join(harmonyRoot, harmonyMatch[1], `${harmonyMatch[2]}.wav`));
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': body.length,
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }

    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root + sep) && filePath !== root) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(filePath);
    if (!info.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, {
      'content-type': mime[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

// HTTPS の証明書（certs/voice-trader.pfx）があれば HTTPS で起動する。
// スマホのマイクは https か localhost でしか使えないため。
// デスクトップで使うときは HTTP のままにしたいので、HTTPS=1 のときだけ有効にする。
let server;
let scheme = 'http';
const useHttps = process.env.HTTPS === '1' || !!process.env.PFX_FILE;
if (useHttps) {
  const pfx = await readFile(process.env.PFX_FILE || join(root, 'certs', 'voice-trader.pfx'));
  server = createHttpsServer(
    { pfx, passphrase: process.env.PFX_PASSPHRASE || 'voice-trader' },
    handleRequest,
  );
  scheme = 'https';
} else {
  server = createHttpServer(handleRequest);
}

server.listen(port, host, () => {
  console.log(`VoiceTrader: ${scheme}://localhost:${port}`);
  if (host === '0.0.0.0' || host === '::') {
    for (const list of Object.values(networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === 'IPv4' && !net.internal) {
          console.log(`  LAN: ${scheme}://${net.address}:${port}`);
        }
      }
    }
  }
});
