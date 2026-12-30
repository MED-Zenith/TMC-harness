import http from 'http';
import { promises as fs, existsSync, readFileSync, createReadStream } from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { StudioWorkspaceManager } from './workspaceManager.js';
import { handleStudioChat, type ChatRequest } from './chatHandler.js';
import { renderStudioUiHtml } from './studioUiHtml.js';
import { envFileCandidates } from '../cli/envFiles.js';

// Load environment (.env)
function loadEnv(): void {
  const candidates = envFileCandidates(process.cwd());
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      try {
        const content = readFileSync(envPath, 'utf-8');
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const key = trimmed.slice(0, eqIdx).trim();
            let val = trimmed.slice(eqIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
              val = val.slice(1, -1);
            }
            if (process.env[key] === undefined) {
              process.env[key] = val;
            }
          }
        }
      } catch {}
    }
  }
}

loadEnv();

const PORT = Number(process.env['PORT']) || 3000;
const workspace = new StudioWorkspaceManager();

// Find TMC root directory and report path
const tmcRootDir = path.resolve('.');
const repoRootDir = path.resolve('..');
const REPORT_PATH = path.join(tmcRootDir, 'harness_telemetry_report.json');

let isHarnessRunning = false;

function getLatestReport(): any {
  try {
    if (existsSync(REPORT_PATH)) {
      return JSON.parse(readFileSync(REPORT_PATH, 'utf-8'));
    }
  } catch (err) {
    console.error('Error reading report:', err);
  }
  return null;
}

export async function startStudioServer(): Promise<http.Server> {
  // Initialize workspace with sample files if not already populated
  await workspace.initialize();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Helper: read JSON body
    const readJsonBody = async <T>(): Promise<T> => {
      return new Promise<T>((resolve, reject) => {
        let data = '';
        req.on('data', chunk => { data += chunk; });
        req.on('end', () => {
          try {
            resolve(data ? JSON.parse(data) : {});
          } catch (err) {
            reject(err);
          }
        });
        req.on('error', reject);
      });
    };

    try {
      // 1. GET /api/workspace
      if (req.method === 'GET' && url.pathname === '/api/workspace') {
        const state = await workspace.getState();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(state));
        return;
      }

      // 2. POST /api/chat
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        const body = await readJsonBody<ChatRequest>();
        const chatRes = await handleStudioChat(workspace, body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(chatRes));
        return;
      }

      // 3. POST /api/rollback
      if (req.method === 'POST' && url.pathname === '/api/rollback') {
        const rbRes = await workspace.rollbackAcidSnapshot();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(rbRes));
        return;
      }

      // 4. POST /api/file
      if (req.method === 'POST' && url.pathname === '/api/file') {
        const body = await readJsonBody<{ path: string; content: string }>();
        if (!body.path || body.content === undefined) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'path ve content parametreleri zorunludur' }));
          return;
        }
        await workspace.saveFile(body.path, body.content);
        const state = await workspace.getState();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, path: body.path, state }));
        return;
      }

      // 5. POST /api/reset-workspace
      if (req.method === 'POST' && url.pathname === '/api/reset-workspace') {
        await workspace.initialize(true);
        const state = await workspace.getState();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: 'Workspace varsayılana sıfırlandı', state }));
        return;
      }

      // 6. GET /api/report
      if (req.method === 'GET' && url.pathname === '/api/report') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(getLatestReport() || { error: 'No report available' }));
        return;
      }

      // 7. POST /api/run-harness & /api/run-mock
      if (req.method === 'POST' && (url.pathname === '/api/run-harness' || url.pathname === '/api/run-mock')) {
        if (isHarnessRunning) {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'busy', message: 'Harness şu anda zaten çalışıyor' }));
          return;
        }

        isHarnessRunning = true;
        const isMock = url.pathname === '/api/run-mock';
        const cmd = isMock ? 'npx tsx src/harness/apiHarness.ts --provider mock' : 'npx tsx src/harness/apiHarness.ts';

        console.log(`[TMC Studio] Harness başlatılıyor: ${cmd}`);
        exec(cmd, { cwd: tmcRootDir }, (error, stdout, stderr) => {
          isHarnessRunning = false;
          console.log(`[TMC Studio] Harness tamamlandı: ${cmd}`);
        });

        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'started', mode: isMock ? 'mock' : 'live' }));
        return;
      }

      // 8. GET /api/status
      if (req.method === 'GET' && url.pathname === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ isRunning: isHarnessRunning }));
        return;
      }

      // 9. Static Showcase Files
      const staticFiles: Record<string, string> = {
        '/tmc_live_showcase.html': path.join(repoRootDir, 'tmc_live_showcase.html'),
        '/internet_benchmark_arena.html': path.join(repoRootDir, 'internet_benchmark_arena.html'),
        '/tmc_live.html': path.join(repoRootDir, 'tmc_live.html'),
      };

      if (staticFiles[url.pathname]) {
        const filePath = staticFiles[url.pathname]!;
        if (existsSync(filePath)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          createReadStream(filePath).pipe(res);
          return;
        }
      }

      // 10. Default Interactive Studio UI
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderStudioUiHtml());
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    } catch (err: any) {
      console.error('[TMC Studio Server Error]:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Internal Server Error' }));
    }
  });

  return new Promise((resolve) => {
    server.listen(PORT, () => {
      console.log(`[TMC Interactive Studio] Sunucu http://localhost:${PORT} üzerinde başarıyla başlatıldı.`);
      resolve(server);
    });
  });
}

// Direct execution
if (process.argv[1] && (process.argv[1].endsWith('studioServer.ts') || process.argv[1].endsWith('studioServer.js'))) {
  startStudioServer().catch(err => {
    console.error('Server başlatılamadı:', err);
    process.exit(1);
  });
}
