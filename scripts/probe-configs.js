#!/usr/bin/env node
/**
 * Live probe of every installation config in servers/.
 *
 * Remote configs: MCP initialize over Streamable HTTP (SSE fallback), tools/list when
 * no auth is needed, and the OAuth discovery chain (RFC 9728 protected resource
 * metadata -> RFC 8414 authorization server metadata -> registration support) when
 * the endpoint answers 401.
 *
 * Local configs: package / image existence check, then spawn with a clean environment
 * and dummy parameter values, MCP initialize + tools/list over stdio.
 *
 * No real credentials are ever used. Results are written as JSON.
 *
 * Usage:
 *   node scripts/probe-configs.js [--kind remote|local|all] [--only id,id]
 *        [--concurrency N] [--timeout ms] [--out file.json]
 */
import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import yaml from 'js-yaml';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const KIND = opt('kind', 'all');
const ONLY = opt('only', '') ? new Set(opt('only').split(',')) : null;
const CONCURRENCY = Number(opt('concurrency', KIND === 'remote' ? 16 : 4));
const STDIO_TIMEOUT = Number(opt('timeout', 120000));
const HTTP_TIMEOUT = 20000;
const OUT = opt('out', `probe-results-${KIND}.json`);
const PROTOCOL = '2025-11-25';
const CLIENT = { name: 'mcp-registry-probe', version: '1.0.0' };

const SCRATCH = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mcp-probe-'));
fsSync.writeFileSync(path.join(SCRATCH, 'probe.db'), '');
// A git repo so git servers have something valid to open.
try {
  const { execFileSync } = await import('child_process');
  execFileSync('git', ['init', '-q', SCRATCH]);
  fsSync.writeFileSync(path.join(SCRATCH, 'README.md'), 'probe\n');
  execFileSync('git', ['-C', SCRATCH, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qam', 'init'], { stdio: 'ignore' });
} catch {
  /* git missing: git servers will report it */
}

// ---------------------------------------------------------------- params

function dummyFor(p) {
  if (p.default !== undefined && p.default !== '') return p.default;
  if (p.choices?.length) return p.choices[0];
  const k = p.key.toUpperCase();
  if (/LOG_LEVEL/.test(k)) return 'INFO';
  if (!p.secret && p.placeholder && !/your|<|>|xxx|\.\.\./i.test(p.placeholder) && !/(^|_)(PATH|DIR|FILE)/.test(k)) return p.placeholder;
  if (/(^|_)(PATH|DIR|DIRECTORY|FOLDER|ROOT|REPO|REPOSITORY)(_|$)/.test(k)) {
    if (/DB|SQLITE/.test(k)) return path.join(SCRATCH, 'probe.db');
    return SCRATCH;
  }
  if (/URL|URI|HOST|ENDPOINT|DOMAIN|SUBDOMAIN|INSTANCE|TENANT|WORKSPACE|REGION|ORG|ACCOUNT|PROJECT|SITE/.test(k)) {
    if (p.placeholder && !/your|<|>|xxx/i.test(p.placeholder)) return p.placeholder;
    if (/URL|URI|ENDPOINT/.test(k)) return p.placeholder || 'https://example.invalid';
    if (/PORT/.test(k)) return '5432';
    return p.placeholder || 'example';
  }
  if (/PORT/.test(k)) return '5432';
  if (/TIMEZONE/.test(k)) return 'UTC';
  return `dummy-${p.key.toLowerCase()}`;
}

function substitute(text, params) {
  return text.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, k) => params[k] ?? `dummy-${k.toLowerCase()}`);
}

// ---------------------------------------------------------------- http helpers

async function timedFetch(url, init = {}, ms = HTTP_TIMEOUT) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, redirect: init.redirect || 'follow' });
  } finally {
    clearTimeout(t);
  }
}

function parseRpcBody(text, contentType) {
  // JSON or SSE framed JSON-RPC.
  const msgs = [];
  if ((contentType || '').includes('text/event-stream') || /^(event|data|id):/m.test(text)) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n');
      if (!data) continue;
      try {
        msgs.push(JSON.parse(data));
      } catch {
        /* ignore */
      }
    }
  } else {
    try {
      const j = JSON.parse(text);
      Array.isArray(j) ? msgs.push(...j) : msgs.push(j);
    } catch {
      /* ignore */
    }
  }
  return msgs;
}

async function readLimited(res, max = 64 * 1024, ms = 10000) {
  // SSE responses may stay open; read until we have a JSON-RPC message or the cap.
  const reader = res.body?.getReader();
  if (!reader) return '';
  let out = '';
  const dec = new TextDecoder();
  const deadline = Date.now() + ms;
  try {
    while (out.length < max && Date.now() < deadline) {
      const r = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), Math.max(1, deadline - Date.now()))),
      ]);
      if (r.timeout || r.done) break;
      out += dec.decode(r.value, { stream: true });
      if (/"jsonrpc"/.test(out) && /\n\n|\r\n\r\n|}\s*$/.test(out) && !/^\s*$/.test(out)) {
        if ((res.headers.get('content-type') || '').includes('event-stream')) {
          if (/data:.*"jsonrpc".*\r?\n\r?\n/s.test(out)) break;
        } else if (out.trim().endsWith('}') || out.trim().endsWith(']')) {
          try {
            JSON.parse(out);
            break;
          } catch {
            /* keep reading */
          }
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return out;
}

async function rpcPost(url, headers, body, sessionId, protocolVersion = PROTOCOL) {
  const h = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': protocolVersion,
    'User-Agent': 'mcp-registry-probe/1.0',
    ...headers,
  };
  if (sessionId) h['Mcp-Session-Id'] = sessionId;
  const res = await timedFetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const text = body.id === undefined ? await res.text().catch(() => '') : await readLimited(res, 4 * 1024 * 1024, 15000);
  return { res, text, msgs: parseRpcBody(text, res.headers.get('content-type')) };
}

async function getJson(url) {
  try {
    const res = await timedFetch(url, { headers: { Accept: 'application/json' } }, 12000);
    if (!res.ok) return { status: res.status };
    const j = await res.json();
    return { status: res.status, json: j };
  } catch (e) {
    return { error: e.cause?.code || e.message };
  }
}

function parseWwwAuth(h) {
  if (!h) return {};
  const out = { scheme: h.split(/\s/)[0] };
  for (const m of h.matchAll(/([a-zA-Z_]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

async function oauthDiscovery(url, wwwAuth) {
  const u = new URL(url);
  const d = { prm: null, as: null };
  const prmCandidates = [];
  if (wwwAuth.resource_metadata) prmCandidates.push(wwwAuth.resource_metadata);
  const p = u.pathname.replace(/\/$/, '');
  if (p) prmCandidates.push(`${u.origin}/.well-known/oauth-protected-resource${p}`);
  prmCandidates.push(`${u.origin}/.well-known/oauth-protected-resource`);
  for (const c of prmCandidates) {
    const r = await getJson(c);
    if (r.json) {
      d.prm = { url: c, authorization_servers: r.json.authorization_servers, resource: r.json.resource };
      break;
    }
  }
  // Authorization server: from PRM, else legacy (2025-03-26) fallback to server origin.
  const issuers = d.prm?.authorization_servers?.length ? d.prm.authorization_servers : [u.origin];
  d.asSource = d.prm?.authorization_servers?.length ? 'prm' : 'legacy-origin';
  const issuer = issuers[0];
  const iu = new URL(issuer);
  const ip = iu.pathname.replace(/\/$/, '');
  const asCandidates = ip
    ? [
        `${iu.origin}/.well-known/oauth-authorization-server${ip}`,
        `${iu.origin}/.well-known/openid-configuration${ip}`,
        `${iu.origin}${ip}/.well-known/openid-configuration`,
      ]
    : [`${iu.origin}/.well-known/oauth-authorization-server`, `${iu.origin}/.well-known/openid-configuration`];
  for (const c of asCandidates) {
    const r = await getJson(c);
    if (r.json && (r.json.authorization_endpoint || r.json.token_endpoint)) {
      d.as = {
        url: c,
        issuer: r.json.issuer,
        registration_endpoint: !!r.json.registration_endpoint,
        cimd: !!r.json.client_id_metadata_document_supported,
        pkce: (r.json.code_challenge_methods_supported || []).includes('S256'),
      };
      break;
    }
  }
  return d;
}

async function sseLegacyProbe(url, headers) {
  try {
    const res = await timedFetch(url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream', 'User-Agent': 'mcp-registry-probe/1.0', ...headers },
    });
    if (res.status === 401 || res.status === 403) return { status: res.status, auth: true };
    if (!(res.headers.get('content-type') || '').includes('event-stream')) return { status: res.status };
    const text = await readLimited(res, 16384, 8000);
    return { status: res.status, endpoint: /event:\s*endpoint/.test(text) };
  } catch (e) {
    return { error: e.cause?.code || e.message };
  }
}

async function probeRemote(entry, inst, cfg, params) {
  const r = { kind: 'remote', url: cfg.url };
  const hasUserUrlParam = /\$\{/.test(cfg.url);
  const url = substitute(cfg.url, params);
  r.testedUrl = url;
  const headers = {};
  for (const [k, v] of Object.entries(cfg.headers || {})) headers[k] = substitute(String(v), params);
  if (hasUserUrlParam) r.urlNeedsUserValue = true;

  let init;
  try {
    init = await rpcPost(url, headers, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT },
    });
  } catch (e) {
    r.error = e.cause?.code || e.name || e.message;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(url)) {
      r.status = 'skip';
      r.reason = 'local-app-endpoint';
    } else if (hasUserUrlParam) {
      r.status = 'skip';
      r.reason = 'url-needs-user-value';
    } else {
      r.status = 'fail';
      r.reason = 'unreachable';
    }
    return r;
  }
  const { res, msgs } = init;
  r.http = res.status;
  r.contentType = res.headers.get('content-type');
  r.finalUrl = res.url !== url ? res.url : undefined;

  if (res.status === 401 || res.status === 403) {
    const wa = parseWwwAuth(res.headers.get('www-authenticate'));
    r.wwwAuthenticate = res.headers.get('www-authenticate') || null;
    if (inst.auth === 'oauth' || wa.resource_metadata || /bearer/i.test(wa.scheme || '')) {
      r.oauth = await oauthDiscovery(url, wa);
    }
    if (inst.auth === 'oauth') {
      if (r.oauth?.as) {
        const dyn = r.oauth.as.registration_endpoint || r.oauth.as.cimd;
        r.status = dyn ? 'pass' : 'warn';
        r.reason = dyn ? 'oauth-discovery-complete' : 'oauth-no-dynamic-registration';
      } else {
        r.status = 'warn';
        r.reason = 'oauth-metadata-missing';
      }
    } else if ((inst.auth || 'none') === 'none') {
      r.status = 'warn';
      r.reason = r.oauth?.prm ? 'labelled-no-auth-but-requires-oauth' : 'labelled-no-auth-but-access-denied';
    } else {
      r.status = 'pass';
      r.reason = 'auth-required-dummy-rejected';
    }
    return r;
  }
  if (res.status === 400 && /authori[sz]ation|token|api[ _-]?key|credential/i.test(init.text) && (inst.auth || 'none') !== 'none') {
    r.status = 'pass';
    r.reason = 'auth-required-dummy-rejected';
    r.bodySample = init.text.slice(0, 200);
    return r;
  }

  const initMsg = msgs.find((m) => m.id === 1);
  if (initMsg?.result) {
    r.serverInfo = initMsg.result.serverInfo;
    r.protocolVersion = initMsg.result.protocolVersion;
    const sid = res.headers.get('mcp-session-id');
    try {
      const pv = r.protocolVersion || PROTOCOL;
      await rpcPost(url, headers, { jsonrpc: '2.0', method: 'notifications/initialized' }, sid, pv);
      const tl = await rpcPost(url, headers, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sid, pv);
      const t = tl.msgs.find((m) => m.id === 2 || m.id === '2');
      if (t?.result) r.toolCount = (t.result.tools || []).length;
      else if (t?.error) r.toolsError = t.error.message;
      else {
        r.toolsError = `HTTP ${tl.res.status}`;
        r.toolsBodySample = tl.text.slice(0, 300).replace(/\s+/g, ' ');
        r.toolsWwwAuthenticate = tl.res.headers.get('www-authenticate') || undefined;
      }
    } catch (e) {
      r.toolsError = e.message;
    }
    r.status = 'pass';
    r.reason = r.toolCount !== undefined ? 'initialized-tools-listed' : 'initialized';
    if (r.toolCount === undefined && /auth|token|unauthori|401|403/i.test(`${r.toolsError} ${r.toolsBodySample || ''} ${r.toolsWwwAuthenticate || ''}`))
      r.reason = 'initialized-tools-need-auth';
    if (inst.auth === 'oauth' && r.toolCount !== undefined) r.note = 'labelled oauth but tools/list works without a token';
    return r;
  }
  if (initMsg?.error) {
    r.rpcError = initMsg.error;
    const authish = /auth|token|key|credential|unauthori|forbidden|permission/i.test(initMsg.error.message || '');
    r.status = authish ? 'pass' : 'warn';
    r.reason = authish ? 'auth-required-dummy-rejected' : 'initialize-rpc-error';
    return r;
  }

  // Not a Streamable HTTP answer: try legacy SSE.
  const sse = await sseLegacyProbe(url, headers);
  r.sse = sse;
  if (sse.endpoint) {
    r.status = (inst.transports || []).includes('sse') ? 'pass' : 'warn';
    r.reason = (inst.transports || []).includes('sse') ? 'legacy-sse-endpoint' : 'legacy-sse-but-labelled-streamable-http';
    return r;
  }
  if (sse.auth) {
    r.status = 'pass';
    r.reason = 'auth-required-dummy-rejected';
    return r;
  }
  r.status = 'fail';
  r.reason = res.status === 404 ? 'not-found' : res.status >= 500 ? 'server-error' : 'not-an-mcp-response';
  r.bodySample = init.text.slice(0, 200).replace(/\s+/g, ' ');
  return r;
}

// ---------------------------------------------------------------- local

function cleanEnv(extra) {
  const keep = [
    'PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR', 'USER',
    'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'PIP_CERT', 'UV_NATIVE_TLS', 'CURL_CA_BUNDLE',
    'npm_config_https_proxy', 'npm_config_noproxy', 'npm_config_cafile', 'UV_CACHE_DIR', 'npm_config_cache',
  ];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.CI = '1';
  if (env.UV_NATIVE_TLS) {
    env.UV_SYSTEM_CERTS = env.UV_NATIVE_TLS;
    delete env.UV_NATIVE_TLS;
  }
  return { ...env, ...extra };
}

async function packageCheck(cfg) {
  const args = cfg.args || [];
  if (cfg.command === 'npx') {
    const pkgArg = args.find((a) => !a.startsWith('-'));
    if (!pkgArg) return { ok: false, detail: 'no package argument' };
    const m = pkgArg.match(/^(@?[^@]+)(?:@(.+))?$/);
    const name = m[1];
    const ver = m[2];
    const r = await getJson(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
    if (!r.json) return { ok: false, registry: 'npm', name, detail: `npm ${r.status || r.error}` };
    const latest = r.json['dist-tags']?.latest;
    if (ver && ver !== 'latest' && !r.json.versions?.[ver] && !r.json['dist-tags']?.[ver])
      return { ok: false, registry: 'npm', name, detail: `version ${ver} not published (latest ${latest})` };
    const dep = r.json.versions?.[latest]?.deprecated;
    return { ok: true, registry: 'npm', name, latest, deprecated: dep || undefined };
  }
  if (cfg.command === 'uvx' || cfg.command === 'uv') {
    let name;
    const fi = args.indexOf('--from');
    if (fi >= 0) name = args[fi + 1];
    else name = args.find((a, i) => !a.startsWith('-') && !['run', 'tool'].includes(a) && args[i - 1] !== '--directory' && args[i - 1] !== '--python');
    if (!name) return { ok: true, detail: 'no package detected' };
    if (/^git\+|^https?:/.test(name)) return { ok: true, detail: `non-registry source ${name}` };
    const m = name.match(/^([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?(?:(==|@)(.+))?$/);
    if (!m) return { ok: true, detail: `unparsed ${name}` };
    const r = await getJson(`https://pypi.org/pypi/${m[1]}/json`);
    if (!r.json) return { ok: false, registry: 'pypi', name: m[1], detail: `pypi ${r.status || r.error}` };
    if (m[3] && m[3] !== 'latest' && !r.json.releases?.[m[3]])
      return { ok: false, registry: 'pypi', name: m[1], detail: `version ${m[3]} not published (latest ${r.json.info.version})` };
    return { ok: true, registry: 'pypi', name: m[1], latest: r.json.info.version };
  }
  if (cfg.command === 'docker') {
    const runIdx = args.indexOf('run');
    let image;
    for (let i = runIdx + 1; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith('-')) {
        if (/^(-e|--env|-v|--volume|--mount|--name|--network|-p|--pull|--platform)$/.test(a)) i++;
        continue;
      }
      image = a;
      break;
    }
    if (!image) return { ok: false, detail: 'no image found in args' };
    const r = await runCmd('docker', ['manifest', 'inspect', image], 60000);
    return r.code === 0 ? { ok: true, registry: 'docker', name: image } : { ok: false, registry: 'docker', name: image, detail: r.stderr.trim().slice(0, 200) };
  }
  return { ok: null, detail: `command "${cfg.command}" is not from a package registry` };
}

function runCmd(cmd, args, ms) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env: process.env });
    let stdout = '';
    let stderr = '';
    const t = setTimeout(() => c.kill('SIGKILL'), ms);
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('error', (e) => {
      clearTimeout(t);
      resolve({ code: -1, stdout, stderr: e.message });
    });
    c.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr });
    });
  });
}

function stdioHandshake(command, args, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(command, args, { env, cwd: SCRATCH, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      return resolve({ outcome: 'spawn-error', error: e.message });
    }
    let out = '';
    let err = '';
    let errHead = '';
    let done = false;
    const result = {};
    const finish = (outcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      resolve({ outcome, ...result, ms: Date.now() - started, stderrHead: errHead, stderrTail: err.slice(-800) });
    };
    const timer = setTimeout(() => finish(result.serverInfo ? 'initialized-no-tools' : 'timeout'), STDIO_TIMEOUT);
    child.on('error', (e) => {
      result.error = e.message;
      finish('spawn-error');
    });
    child.on('exit', (code) => {
      result.exitCode = code;
      setTimeout(() => finish(result.serverInfo ? 'initialized-then-exited' : 'exited'), 200);
    });
    child.stderr.on('data', (d) => {
      if (errHead.length < 1500) errHead = (errHead + d).slice(0, 1500);
      err += d;
      if (err.length > 20000) err = err.slice(-10000);
    });
    child.stdout.on('data', (d) => {
      out += d;
      const lines = out.split('\n');
      out = lines.pop();
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('{')) {
          // Some CLIs print usage or errors to stdout.
          if (s && errHead.length < 1500) errHead = (errHead + s + '\n').slice(0, 1500);
          continue;
        }
        let m;
        try {
          m = JSON.parse(s);
        } catch {
          continue;
        }
        if (m.method && m.id !== 1 && m.id !== 2 && errHead.length < 1500) {
          // Server-side log notifications often carry the startup error.
          errHead = (errHead + JSON.stringify(m.params || {}).slice(0, 300) + '\n').slice(0, 1500);
        }
        if (m.id === 1) {
          if (m.result) {
            result.serverInfo = m.result.serverInfo;
            result.protocolVersion = m.result.protocolVersion;
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          } else {
            result.rpcError = m.error;
            finish('initialize-error');
          }
        } else if (m.id === 2) {
          if (m.result) {
            result.toolCount = (m.result.tools || []).length;
            result.tools = (m.result.tools || []).slice(0, 5).map((t) => t.name);
            finish('tools-listed');
          } else {
            result.toolsError = m.error;
            finish('initialized-tools-error');
          }
        }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT },
      }) + '\n',
    );
  });
}

const CRED_RE = /(api[_ -]?key|token|secret|password|credential|unauthori[sz]ed|forbidden|401|403|missing required|is required|must be set|not set|environment variable|authenticat|invalid key|access key)/i;
const PKG_RE = /(yanked|404 Not Found|E404|could not determine executable|No solution found|not found in the package registry|Unable to find image|pull access denied|manifest unknown|No matching distribution|is not in the npm registry|ENOENT)/i;

async function probeLocal(entry, inst, cfg, params) {
  const r = { kind: 'local', command: cfg.command, args: cfg.args };
  if (cfg.command === 'cmd') {
    r.status = 'skip';
    r.reason = 'windows-only-command';
    return r;
  }
  const pc = await packageCheck(cfg).catch((e) => ({ ok: false, detail: e.message }));
  r.package = pc;
  if (pc.ok === false) {
    r.status = 'fail';
    r.reason = 'package-not-found';
    return r;
  }
  if (pc.ok === null) {
    const which = await runCmd('sh', ['-c', `command -v ${cfg.command}`], 5000);
    if (which.code !== 0) {
      r.status = 'skip';
      r.reason = 'non-registry-binary-not-installed';
      return r;
    }
  }
  const args = (cfg.args || []).map((a) => substitute(String(a), params));
  const env = {};
  for (const [k, v] of Object.entries(cfg.env || {})) env[k] = substitute(String(v), params);
  let command = cfg.command;
  let fullArgs = args;
  if (/^python3?$/.test(cfg.command) && args[0] === '-m') {
    // "python -m module" assumes a prior pip install; emulate it in a throwaway uv env.
    const pkg = args[1].replace(/_/g, '-');
    r.emulatedInstall = `uv run --no-project --with ${pkg} python ...`;
    command = 'uv';
    fullArgs = ['run', '--no-project', '--with', pkg, 'python', ...args];
  }
  let h = await stdioHandshake(command, fullArgs, cleanEnv(env));
  if (/ENOTEMPTY|EEXIST|ERR_MODULE_NOT_FOUND/.test(h.stderrTail || '') && !h.serverInfo) {
    // Concurrent npx installs of one package can corrupt each other: retry once.
    await new Promise((res) => setTimeout(res, 3000));
    h = await stdioHandshake(command, fullArgs, cleanEnv(env));
    r.retried = true;
  }
  Object.assign(r, h);
  const stderr = ((h.stderrHead || '') + '\n...\n' + (h.stderrTail || ''))
    .split('\n')
    .filter((l) => !/UV_NATIVE_TLS|^warning: |Installed \d+ packages|npm warn|npm notice/i.test(l))
    .join('\n');
  r.stderrHead = (h.stderrHead || '').slice(0, 700);
  r.stderrTail = (h.stderrTail || '').slice(-500);
  if (h.outcome === 'tools-listed') {
    r.status = 'pass';
    r.reason = 'initialized-tools-listed';
  } else if (h.serverInfo) {
    r.status = 'pass';
    r.reason = h.outcome;
  } else if (h.outcome === 'initialize-error') {
    r.status = CRED_RE.test(JSON.stringify(h.rpcError)) ? 'pass' : 'warn';
    r.reason = r.status === 'pass' ? 'starts-needs-real-credentials' : 'initialize-rpc-error';
  } else if (PKG_RE.test(stderr)) {
    r.status = 'fail';
    r.reason = 'package-or-binary-not-runnable';
  } else if (/listening on|Starting .* (SSE|HTTP) transport|server (is )?running on http|Listening on http|url": "http:\/\/localhost/i.test(stderr) && !h.serverInfo) {
    r.status = 'warn';
    r.reason = 'started-http-server-not-stdio';
  } else if (/^\s*(usage:|USAGE)|unknown (flag|option|command)|unrecognized arguments|has been removed|Run '.*' to start/im.test(stderr)) {
    r.status = 'fail';
    r.reason = 'wrong-arguments';
  } else if (/needs Node\.js \d+|requires Node\.js|Unsupported engine/i.test(stderr)) {
    r.status = 'warn';
    r.reason = 'needs-newer-node';
  } else if (/keytar native addon|libsecret/i.test(stderr)) {
    r.status = 'warn';
    r.reason = 'native-keychain-unavailable-on-linux';
  } else if (/cannot import name|ImportError|has no attribute|eval_type_backport/i.test(stderr) && !CRED_RE.test(stderr.split('...')[0])) {
    r.status = 'fail';
    r.reason = 'broken-with-current-dependencies';
  } else if (/No module named|command not found|not recognized|yanked|Failed to spawn/i.test(stderr)) {
    r.status = 'fail';
    r.reason = 'package-or-binary-not-runnable';
  } else if (h.outcome === 'exited' && CRED_RE.test(stderr)) {
    r.status = 'pass';
    r.reason = 'starts-needs-real-credentials';
  } else if (h.outcome === 'exited' && /ECONNREFUSED|ENOTFOUND|dial tcp|no such host|UnknownHost|Name does not resolve|connect|example\.invalid|getaddrinfo|could not connect|connection/i.test(stderr)) {
    r.status = 'pass';
    r.reason = 'starts-needs-real-backend';
  } else if (h.outcome === 'timeout') {
    r.status = 'warn';
    r.reason = 'no-initialize-response';
  } else {
    r.status = 'fail';
    r.reason = h.outcome === 'exited' ? 'crashed' : h.outcome;
  }
  return r;
}

// ---------------------------------------------------------------- main

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
        done++;
        const o = out[idx];
        process.stderr.write(`[${done}/${items.length}] done\n`);
        void o;
      }
    }),
  );
  return out;
}

async function main() {
  const files = (await fs.readdir('servers')).filter((f) => /\.ya?ml$/.test(f)).sort();
  const jobs = [];
  for (const f of files) {
    const s = yaml.load(await fs.readFile(path.join('servers', f), 'utf8'));
    if (ONLY && !ONLY.has(s.id)) continue;
    s.installations.forEach((inst, idx) => {
      const cfg = JSON.parse(inst.config);
      const kind = cfg.url ? 'remote' : 'local';
      if (KIND !== 'all' && KIND !== kind) return;
      jobs.push({ s, inst, idx, cfg, kind });
    });
  }
  const groups = new Map();
  for (const j of jobs) {
    if (!groups.has(j.s.id)) groups.set(j.s.id, []);
    groups.get(j.s.id).push(j);
  }
  const runOne = async ({ s, inst, idx, cfg, kind }) => {
    const params = {};
    for (const p of inst.parameters || []) params[p.key] = dummyFor(p);
    const base = {
      id: s.id,
      name: s.name,
      file: `servers/${s.id}.yaml`,
      installationIndex: idx,
      installation: inst.name,
      auth: inst.auth || 'none',
      transports: inst.transports,
      recommended: !!inst.recommended,
      hasParams: Object.keys(params).length > 0,
    };
    try {
      const r = kind === 'remote' ? await probeRemote(s, inst, cfg, params) : await probeLocal(s, inst, cfg, params);
      return { ...base, ...r, testedAt: new Date().toISOString() };
    } catch (e) {
      return { ...base, kind, status: 'fail', reason: 'probe-error', error: e.message };
    }
  };
  const grouped = await pool([...groups.values()], CONCURRENCY, async (g) => {
    const out = [];
    for (const j of g) {
      const o = await runOne(j);
      process.stderr.write(`  ${o.id} :: ${o.installation} -> ${o.status} (${o.reason})\n`);
      out.push(o);
    }
    return out;
  });
  const results = grouped.flat();
  await fs.writeFile(OUT, JSON.stringify(results, null, 2));
  const tally = {};
  for (const r of results) tally[`${r.status}:${r.reason}`] = (tally[`${r.status}:${r.reason}`] || 0) + 1;
  console.log(JSON.stringify(tally, null, 2));
  console.log(`wrote ${results.length} results to ${OUT}`);
}

await main();
