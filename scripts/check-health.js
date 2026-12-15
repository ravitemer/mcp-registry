import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { ServerSchema } from '../schemas/server-entry.js';
import { extractNpmPackage, extractPyPiPackage, parseGitHubUrl } from './utils.js';

const TIMEOUT_MS = 10000;
const CONCURRENCY = 12;

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      redirect: 'follow',
      ...options,
      headers: { 'User-Agent': 'mcp-registry-health-check', ...(options.headers || {}) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkNpmExists(pkg) {
  try {
    const res = await fetchWithTimeout(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`);
    if (res.ok) {
      const data = await res.json();
      return { ok: true, version: data.version };
    }
    return { ok: false, reason: `npm HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: `npm error: ${err.message}` };
  }
}

export async function checkPyPiExists(pkg) {
  try {
    const res = await fetchWithTimeout(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`);
    if (res.ok) {
      const data = await res.json();
      return { ok: true, version: data.info?.version };
    }
    return { ok: false, reason: `PyPI HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: `PyPI error: ${err.message}` };
  }
}

export async function checkRemoteReachable(remoteUrl) {
  if (remoteUrl.includes('${') || remoteUrl.includes('127.0.0.1') || remoteUrl.includes('localhost')) {
    return { ok: true, skipped: true, reason: 'templated or local URL' };
  }
  try {
    // MCP Streamable HTTP servers typically respond 200, 401/403 (OAuth), 400 (missing JSON-RPC body), or 405 (POST required)
    const res = await fetchWithTimeout(remoteUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'mcp-registry-health-check', version: '1.0.0' },
        },
      }),
    });
    if ([200, 202, 400, 401, 403, 405, 406, 429].includes(res.status)) {
      return { ok: true, status: res.status, authRequired: res.status === 401 || res.status === 403 };
    }
    return { ok: false, status: res.status, reason: `Remote HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: `Remote error: ${err.message}` };
  }
}

export async function checkServerHealth(server, { checkRemotes = true } = {}) {
  const issues = [];
  const warnings = [];
  const details = { id: server.id, name: server.name, status: server.status, checks: [] };

  if (server.status === 'archived') {
    return { ...details, healthy: true, skipped: true, issues, warnings };
  }

  const npmChecked = new Set();
  const pypiChecked = new Set();
  const remoteChecked = new Set();

  for (const inst of server.installations) {
    const npmPkg = extractNpmPackage(inst.config);
    if (npmPkg && !npmChecked.has(npmPkg)) {
      npmChecked.add(npmPkg);
      const r = await checkNpmExists(npmPkg);
      details.checks.push({ type: 'npm', target: npmPkg, ...r });
      if (!r.ok) issues.push(`npm package "${npmPkg}" failed: ${r.reason}`);
    }

    const pypiPkg = extractPyPiPackage(inst.config);
    if (pypiPkg && !pypiChecked.has(pypiPkg)) {
      pypiChecked.add(pypiPkg);
      const r = await checkPyPiExists(pypiPkg);
      details.checks.push({ type: 'pypi', target: pypiPkg, ...r });
      if (!r.ok) issues.push(`PyPI package "${pypiPkg}" failed: ${r.reason}`);
    }

    if (checkRemotes) {
      try {
        const cfg = JSON.parse(inst.config);
        if (cfg.url && !remoteChecked.has(cfg.url)) {
          remoteChecked.add(cfg.url);
          const r = await checkRemoteReachable(cfg.url);
          details.checks.push({ type: 'remote', target: cfg.url, ...r });
          if (!r.ok) warnings.push(`Remote endpoint "${cfg.url}": ${r.reason}`);
        }
      } catch {
        // Caught by validate.js
      }
    }
  }

  // Check primary URL reachability (skip GitHub API rate limits by using HEAD on github.com HTML)
  try {
    const res = await fetchWithTimeout(server.url, { method: 'HEAD' });
    if (res.status === 404) {
      issues.push(`Primary URL returned 404: ${server.url}`);
    } else if (res.status >= 500) {
      warnings.push(`Primary URL returned HTTP ${res.status}: ${server.url}`);
    }
  } catch (err) {
    warnings.push(`Primary URL unreachable (${err.message}): ${server.url}`);
  }

  return {
    ...details,
    healthy: issues.length === 0,
    issues,
    warnings,
  };
}

export async function runHealthCheck({ files = null, serversDir = 'servers', checkRemotes = true } = {}) {
  const allFiles = files || (await fs.readdir(serversDir)).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')).sort();
  const entries = [];

  for (const file of allFiles) {
    const fp = path.isAbsolute(file) || file.includes('/') ? file : path.join(serversDir, file);
    const data = ServerSchema.parse(yaml.load(await fs.readFile(fp, 'utf8')));
    entries.push(data);
  }

  const results = [];
  for (let i = 0; i < entries.length; i += CONCURRENCY) {
    const slice = entries.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(slice.map((s) => checkServerHealth(s, { checkRemotes })));
    results.push(...batchResults);
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const serverIdx = args.indexOf('--server');
  const onlyId = serverIdx !== -1 ? args[serverIdx + 1] : null;
  const skipRemotes = args.includes('--skip-remotes');

  let targetFiles = null;
  if (onlyId) {
    const all = (await fs.readdir('servers')).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
    const match = all.find((f) => f.replace(/\.ya?ml$/, '').replace(/-/g, '_') === onlyId.replace(/-/g, '_'));
    if (!match) {
      console.error(`Server "${onlyId}" not found in servers/`);
      process.exit(1);
    }
    targetFiles = [match];
  }

  if (!jsonMode) console.log('🩺 Running MCP Registry health checks (npm, PyPI, remote endpoints, URLs)...');
  const results = await runHealthCheck({ files: targetFiles, checkRemotes: !skipRemotes });

  const failed = results.filter((r) => !r.healthy);
  const warned = results.filter((r) => r.healthy && r.warnings.length > 0);

  if (jsonMode) {
    console.log(JSON.stringify({ total: results.length, failed: failed.length, warned: warned.length, results }, null, 2));
  } else {
    for (const r of failed) {
      console.error(`❌ ${r.id} (${r.name}):`);
      for (const issue of r.issues) console.error(`   - ${issue}`);
    }
    for (const r of warned) {
      console.warn(`⚠️  ${r.id} (${r.name}):`);
      for (const w of r.warnings) console.warn(`   - ${w}`);
    }
    console.log(`\n📊 Health summary: ${results.length - failed.length}/${results.length} healthy, ${failed.length} failed, ${warned.length} with warnings.`);
  }

  if (failed.length > 0) process.exit(1);
}
