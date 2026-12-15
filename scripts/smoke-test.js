import fs from 'fs/promises';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { ServerSchema } from '../schemas/server-entry.js';

const TIMEOUT_MS = 15000;

async function smokeTestRemote(url) {
  console.log(`🌐 Probing remote MCP endpoint: ${url}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'mcp-registry-smoke-test', version: '1.0.0' },
        },
      }),
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403) {
      const wwwAuth = res.headers.get('www-authenticate') || '(no WWW-Authenticate header)';
      console.log(`🔒 Endpoint reachable and protected (HTTP ${res.status}): ${wwwAuth}`);
      return { ok: true, mode: 'oauth-protected', status: res.status };
    }

    const text = await res.text();
    if (res.ok && (text.includes('protocolVersion') || text.includes('serverInfo') || text.includes('"result"'))) {
      console.log(`✅ Live MCP initialize succeeded (HTTP ${res.status})!`);
      return { ok: true, mode: 'mcp-initialized', status: res.status };
    }

    console.log(`ℹ️  Endpoint responded with HTTP ${res.status} (${res.headers.get('content-type') || 'unknown'})`);
    return { ok: res.status < 500 && res.status !== 404, mode: 'http-response', status: res.status };
  } catch (err) {
    console.error(`❌ Remote probe failed: ${err.message}`);
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

function smokeTestStdio(cfg) {
  return new Promise((resolve) => {
    console.log(`🧪 Spawning stdio MCP server: ${cfg.command} ${(cfg.args || []).join(' ')}`);
    const child = spawn(cfg.command, cfg.args || [], {
      env: { ...process.env, ...(cfg.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      console.error(`❌ Timed out waiting for MCP initialize response after ${TIMEOUT_MS}ms`);
      if (stderrBuf) console.error('stderr:', stderrBuf.slice(0, 400));
      finish({ ok: false, error: 'timeout' });
    }, TIMEOUT_MS);

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.id === 1 && msg.result) {
            const info = msg.result.serverInfo || {};
            console.log(`✅ MCP initialize succeeded! Server: ${info.name || 'unknown'} v${info.version || '?'} (protocol ${msg.result.protocolVersion || '?'})`);
            // Request tools/list next
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          } else if (msg.id === 2 && msg.result) {
            const tools = msg.result.tools || [];
            console.log(`🛠️  tools/list returned ${tools.length} tool(s): ${tools.slice(0, 8).map((t) => t.name).join(', ')}${tools.length > 8 ? '...' : ''}`);
            finish({ ok: true, toolCount: tools.length });
          }
        } catch {
          // Non-JSON log line
        }
      }
    });

    child.on('error', (err) => {
      console.error(`❌ Failed to spawn process: ${err.message}`);
      finish({ ok: false, error: err.message });
    });

    child.on('exit', (code) => {
      if (!settled) {
        console.error(`❌ Process exited early with code ${code}`);
        if (stderrBuf) console.error('stderr:', stderrBuf.slice(0, 400));
        finish({ ok: false, error: `exit ${code}` });
      }
    });

    const initMsg = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'mcp-registry-smoke-test', version: '1.0.0' },
      },
    };
    child.stdin.write(JSON.stringify(initMsg) + '\n');
  });
}

async function main() {
  const args = process.argv.slice(2);
  const serverId = args.find((a) => !a.startsWith('--'));
  const execStdio = args.includes('--exec');

  if (!serverId) {
    console.error('Usage: npm run smoke-test -- <server_id> [--exec]');
    console.error('  Tests remote Streamable HTTP MCP endpoints automatically.');
    console.error('  Pass --exec to also spawn local stdio servers (only for zero-credential servers).');
    process.exit(1);
  }

  const all = (await fs.readdir('servers')).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  const file = all.find((f) => f.replace(/\.ya?ml$/, '').replace(/-/g, '_') === serverId.replace(/-/g, '_'));
  if (!file) {
    console.error(`❌ Server "${serverId}" not found in servers/`);
    process.exit(1);
  }

  const server = ServerSchema.parse(yaml.load(await fs.readFile(path.join('servers', file), 'utf8')));
  console.log(`\n🔬 Smoke-testing "${server.name}" (${server.id})...\n`);

  let anyPassed = false;
  for (const inst of server.installations) {
    const cfg = JSON.parse(inst.config);
    if (cfg.url && !cfg.url.includes('${') && !cfg.url.includes('127.0.0.1')) {
      const r = await smokeTestRemote(cfg.url);
      if (r.ok) anyPassed = true;
    } else if (cfg.command && execStdio) {
      if (inst.config.includes('${')) {
        console.log(`⏭️  Skipping stdio "${inst.name}" because it requires parameter values.`);
        continue;
      }
      const r = await smokeTestStdio(cfg);
      if (r.ok) anyPassed = true;
    }
  }

  if (!anyPassed) {
    console.log('\nℹ️  No runnable smoke test passed (pass --exec for local zero-auth stdio servers).');
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
