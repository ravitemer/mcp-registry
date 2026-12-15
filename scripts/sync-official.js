import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { CATEGORY_IDS, ServerSchema } from '../schemas/server-entry.js';
import { isLikelySecretKey, sanitizeToId } from './utils.js';

const OFFICIAL_REGISTRY_API = 'https://registry.modelcontextprotocol.io/v0.1';
const SERVERS_DIR = 'servers';

/**
 * Fetch the latest version of a server from the Official MCP Registry.
 * @param {string} registryName Reverse-DNS name, e.g. "com.supabase/mcp"
 */
export async function fetchOfficialServer(registryName) {
  const url = `${OFFICIAL_REGISTRY_API}/servers/${encodeURIComponent(registryName)}/versions/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ravitemer-mcp-registry-sync' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status} for ${registryName}` };
    }
    const payload = await res.json();
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pick the cleanest icon URL from the official server.json icons array.
 */
function pickBestIcon(icons = []) {
  if (!Array.isArray(icons) || icons.length === 0) return undefined;
  const valid = icons.filter((i) => i?.src && /^https?:\/\//i.test(i.src));
  if (valid.length === 0) return undefined;
  // Prefer SVG, then larger PNGs (96-256px)
  const svg = valid.find((i) => i.mimeType === 'image/svg+xml' || i.src.endsWith('.svg'));
  if (svg) return svg.src;
  const sorted = [...valid].sort((a, b) => {
    const sizeA = parseInt((a.sizes?.[0] || '0').split('x')[0], 10) || 0;
    const sizeB = parseInt((b.sizes?.[0] || '0').split('x')[0], 10) || 0;
    return sizeB - sizeA;
  });
  return sorted[0].src;
}

/**
 * Normalize a variable key into UPPER_SNAKE_CASE for ${VAR} placeholders.
 */
function toEnvKey(raw) {
  return String(raw || 'VALUE')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase() || 'VALUE';
}

/**
 * Convert an official server.json remote object into a registry Installation.
 */
function convertRemote(remote, index, totalRemotes) {
  const type = remote.type === 'sse' ? 'sse' : 'streamable-http';
  const cfg = { url: remote.url };
  const params = [];
  const usedKeys = new Set();

  // Check URL template variables like {project_id}
  if (remote.variables && typeof remote.variables === 'object') {
    for (const [varName, spec] of Object.entries(remote.variables)) {
      const key = toEnvKey(varName);
      if (cfg.url.includes(`{${varName}}`)) {
        cfg.url = cfg.url.replaceAll(`{${varName}}`, `\${${key}}`);
        if (!usedKeys.has(key)) {
          usedKeys.add(key);
          params.push({
            name: varName.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
            key,
            ...(spec.description ? { description: spec.description } : {}),
            ...(spec.placeholder ? { placeholder: spec.placeholder } : {}),
            ...(spec.default ? { default: spec.default } : {}),
            ...(Array.isArray(spec.choices) && spec.choices.length > 0 ? { choices: spec.choices } : {}),
            required: spec.isRequired !== false,
            secret: Boolean(spec.isSecret ?? isLikelySecretKey(key)),
          });
        }
      }
    }
  }

  let hasAuthHeader = false;
  if (Array.isArray(remote.headers) && remote.headers.length > 0) {
    const headers = {};
    for (const h of remote.headers) {
      if (!h.name) continue;
      if (/^(authorization|x-api-key|api-key|x-auth-token)$/i.test(h.name)) {
        hasAuthHeader = true;
      }
      if (h.value && !h.value.includes('{')) {
        headers[h.name] = h.value;
      } else {
        const key = toEnvKey(h.name === 'Authorization' ? 'API_KEY' : h.name);
        let template = h.value || `{${h.name}}`;
        // Replace any {var} inside header value with ${KEY}
        if (/\{[^}]+\}/.test(template)) {
          template = template.replace(/\{([^}]+)\}/g, () => `\${${key}}`);
        } else {
          template = h.name.toLowerCase() === 'authorization' ? `Bearer \${${key}}` : `\${${key}}`;
        }
        headers[h.name] = template;
        if (!usedKeys.has(key)) {
          usedKeys.add(key);
          params.push({
            name: h.name === 'Authorization' ? 'API Token' : h.name,
            key,
            ...(h.description ? { description: h.description } : {}),
            ...(h.placeholder ? { placeholder: h.placeholder } : {}),
            required: h.isRequired !== false,
            secret: Boolean(h.isSecret ?? isLikelySecretKey(key)),
          });
        }
      }
    }
    if (Object.keys(headers).length > 0) {
      cfg.headers = headers;
    }
  }

  let label;
  if (totalRemotes === 1) {
    label = type === 'streamable-http' ? 'Remote' : 'Remote (SSE)';
  } else {
    try {
      const u = new URL(remote.url.replace(/\{[^}]+\}/g, 'example'));
      const hostPrefix = u.hostname.split('.')[0];
      const pathHint = u.pathname.replace(/^\/+|\/+$/g, '').split('/').filter((p) => p && p !== 'mcp' && p !== 'v1' && p !== 'v2' && p !== 'sse').pop();
      const hint = pathHint || (hostPrefix && hostPrefix !== 'mcp' && hostPrefix !== 'api' && hostPrefix !== 'www' ? hostPrefix : `${index + 1}`);
      label = type === 'streamable-http' ? `Remote (${hint})` : `Remote SSE (${hint})`;
    } catch {
      label = type === 'streamable-http' ? `Remote (${index + 1})` : `Remote SSE (${index + 1})`;
    }
  }

  return {
    name: label,
    description:
      type === 'streamable-http'
        ? hasAuthHeader
          ? 'Connect to the hosted Streamable HTTP MCP server with API credentials'
          : 'Connect directly to the hosted Streamable HTTP MCP server (OAuth / zero local install)'
        : 'Connect via legacy Server-Sent Events (SSE) endpoint',
    config: JSON.stringify(cfg, null, 2),
    prerequisites: [],
    ...(params.length > 0 ? { parameters: params } : {}),
    transports: [type],
    auth: hasAuthHeader ? 'custom-header' : 'oauth',
    ...(type === 'streamable-http' && index === 0 ? { recommended: true } : {}),
  };
}

/**
 * Convert an official server.json package object into a registry Installation.
 */
function convertPackage(pkg) {
  const regType = pkg.registryType;
  if (!['npm', 'pypi', 'oci'].includes(regType)) return null;

  const params = [];
  const usedKeys = new Set();
  const env = {};

  for (const ev of pkg.environmentVariables || []) {
    if (!ev.name) continue;
    const key = toEnvKey(ev.name);
    if (!usedKeys.has(key)) {
      usedKeys.add(key);
      params.push({
        name: ev.name
          .replace(/_/g, ' ')
          .toLowerCase()
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        key,
        ...(ev.description ? { description: ev.description } : {}),
        ...(ev.placeholder ? { placeholder: ev.placeholder } : {}),
        ...(ev.default ? { default: ev.default } : {}),
        ...(Array.isArray(ev.choices) && ev.choices.length > 0 ? { choices: ev.choices } : {}),
        required: ev.isRequired !== false,
        secret: Boolean(ev.isSecret ?? isLikelySecretKey(key)),
      });
    }
    env[ev.name] = `\${${key}}`;
  }

  const extraArgs = [];
  for (const arg of [...(pkg.packageArguments || [])]) {
    if (arg.type === 'positional') {
      // Literal fixed subcommand/flag like "--mcp", "run", "stdio"
      if (typeof arg.value === 'string' && !arg.value.includes('{')) {
        extraArgs.push(arg.value);
      } else if (arg.isRequired) {
        const key = toEnvKey(arg.valueHint || arg.name || 'ARG');
        if (!usedKeys.has(key)) {
          usedKeys.add(key);
          params.push({
            name: (arg.valueHint || arg.name || key).replace(/[_-]+/g, ' '),
            key,
            ...(arg.description ? { description: arg.description } : {}),
            ...(arg.placeholder ? { placeholder: arg.placeholder } : {}),
            required: true,
            secret: Boolean(arg.isSecret ?? isLikelySecretKey(key)),
          });
        }
        extraArgs.push(`\${${key}}`);
      }
    } else if (arg.type === 'named' && arg.name) {
      // Literal fixed named option like "-t stdio"
      if (typeof arg.value === 'string' && !arg.value.includes('{')) {
        extraArgs.push(arg.name, arg.value);
      } else if (arg.isRequired) {
        const key = toEnvKey(arg.valueHint || arg.name);
        if (arg.format === 'boolean') {
          extraArgs.push(arg.name);
        } else {
          if (!usedKeys.has(key)) {
            usedKeys.add(key);
            params.push({
              name: arg.name.replace(/^--+/, '').replace(/[-_]+/g, ' '),
              key,
              ...(arg.description ? { description: arg.description } : {}),
              ...(arg.placeholder ? { placeholder: arg.placeholder } : {}),
              required: true,
              secret: Boolean(arg.isSecret ?? isLikelySecretKey(key)),
            });
          }
          extraArgs.push(arg.name, `\${${key}}`);
        }
      }
    }
  }
  // Include fixed literal positional runtimeArguments (excluding "-y" which npx already adds)
  for (const rArg of pkg.runtimeArguments || []) {
    if (
      rArg.type === 'positional' &&
      typeof rArg.value === 'string' &&
      !rArg.value.includes('{') &&
      rArg.value !== '-y' &&
      rArg.value !== '--yes' &&
      !extraArgs.includes(rArg.value)
    ) {
      extraArgs.push(rArg.value);
    }
  }

  const hasSecret = params.some((p) => p.secret);

  if (regType === 'npm') {
    const cfg = {
      command: 'npx',
      args: ['-y', pkg.identifier, ...extraArgs],
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
    return {
      name: 'NPX',
      description: `Run locally with NPX (${pkg.identifier})`,
      config: JSON.stringify(cfg, null, 2),
      prerequisites: ['Node.js'],
      ...(params.length > 0 ? { parameters: params } : {}),
      transports: ['stdio'],
      auth: hasSecret ? 'api-key' : 'none',
    };
  }

  if (regType === 'pypi') {
    const cfg = {
      command: 'uvx',
      args: [pkg.identifier, ...extraArgs],
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
    return {
      name: 'UVX',
      description: `Run locally with uvx (${pkg.identifier})`,
      config: JSON.stringify(cfg, null, 2),
      prerequisites: ['Python', 'uv'],
      ...(params.length > 0 ? { parameters: params } : {}),
      transports: ['stdio'],
      auth: hasSecret ? 'api-key' : 'none',
    };
  }

  if (regType === 'oci') {
    const dockerArgs = ['run', '-i', '--rm'];
    for (const envName of Object.keys(env)) {
      dockerArgs.push('-e', envName);
    }
    dockerArgs.push(pkg.identifier, ...extraArgs);
    const cfg = {
      command: 'docker',
      args: dockerArgs,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
    return {
      name: 'Docker',
      description: `Run isolated in Docker (${pkg.identifier})`,
      config: JSON.stringify(cfg, null, 2),
      prerequisites: ['Docker'],
      ...(params.length > 0 ? { parameters: params } : {}),
      transports: ['stdio'],
      auth: hasSecret ? 'api-key' : 'none',
    };
  }

  return null;
}

/**
 * Convert an Official MCP Registry API response into a validated ServerSchema object.
 */
export function convertOfficialToRegistryEntry(payload, overrides = {}) {
  const srv = payload.server || payload;
  const rawName = overrides.name || srv.title || srv.name.split('/').pop();
  const id = overrides.id || sanitizeToId(rawName).toLowerCase();

  let repoUrl = srv.repository?.url;
  if (repoUrl && srv.repository?.subfolder && repoUrl.includes('github.com') && !repoUrl.includes('/tree/')) {
    repoUrl = `${repoUrl.replace(/\/$/, '')}/tree/main/${srv.repository.subfolder.replace(/^\//, '')}`;
  }

  const url = overrides.url || repoUrl || srv.websiteUrl || `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(srv.name)}/versions/latest`;
  const homepage = overrides.homepage || (srv.websiteUrl && srv.websiteUrl !== url ? srv.websiteUrl : undefined);
  const icon = overrides.icon || pickBestIcon(srv.icons);

  // Build installations: remotes first (modern zero-install UX), then npm, pypi, oci
  const installations = [];
  const seenInstNames = new Set();

  const allRemotes = (srv.remotes || []).filter((r) => r?.url && /^https?:\/\//i.test(r.url));
  const streamableRemotes = allRemotes.filter((r) => r.type === 'streamable-http');
  // Prefer Streamable HTTP; only include legacy SSE if no Streamable HTTP endpoints exist
  const remotes = (streamableRemotes.length > 0 ? streamableRemotes : allRemotes).slice(0, overrides.maxRemotes || 6);

  remotes.forEach((remote, idx) => {
    const inst = convertRemote(remote, idx, remotes.length);
    if (!seenInstNames.has(inst.name.toLowerCase())) {
      seenInstNames.add(inst.name.toLowerCase());
      installations.push(inst);
    }
  });

  const pkgOrder = { npm: 0, pypi: 1, oci: 2 };
  const pkgs = [...(srv.packages || [])].sort(
    (a, b) => (pkgOrder[a.registryType] ?? 9) - (pkgOrder[b.registryType] ?? 9)
  );

  for (const pkg of pkgs) {
    const inst = convertPackage(pkg);
    if (inst && !seenInstNames.has(inst.name.toLowerCase())) {
      seenInstNames.add(inst.name.toLowerCase());
      installations.push(inst);
    }
  }

  if (installations.length > 0 && !installations.some((i) => i.recommended)) {
    installations[0].recommended = true;
  }

  const authorFromNs = srv.name.startsWith('io.github.')
    ? srv.name.split('/')[0].replace('io.github.', '')
    : srv.name.split('/')[0].split('.').reverse().slice(0, 1)[0];

  const desc = (overrides.description || srv.description || `${rawName} MCP server`).trim();
  const safeDesc = desc.length > 395 ? `${desc.slice(0, 392)}...` : desc;

  const entry = {
    id,
    name: rawName,
    description: safeDesc,
    author: overrides.author || authorFromNs || rawName,
    url,
    ...(homepage ? { homepage } : {}),
    ...(icon ? { icon } : {}),
    ...(overrides.license ? { license: overrides.license } : {}),
    ...(srv.version ? { version: srv.version } : {}),
    officialRegistryName: srv.name,
    category: overrides.category || 'other',
    tags: overrides.tags && overrides.tags.length > 0 ? overrides.tags : [id.replace(/_/g, '-'), 'mcp'],
    installations: overrides.installations || installations,
    status: overrides.status || 'active',
    official: overrides.official ?? false,
    featured: overrides.featured ?? false,
    verified: overrides.verified ?? false,
  };

  return ServerSchema.parse(entry);
}

/**
 * Sync existing servers/*.yaml that have `officialRegistryName` against the Official MCP Registry.
 */
export async function syncExistingServers({ write = false, serversDir = SERVERS_DIR } = {}) {
  console.log(`🔄 Syncing servers with Official MCP Registry (${write ? 'WRITE' : 'DRY-RUN'})...`);
  const files = (await fs.readdir(serversDir)).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')).sort();

  let checked = 0;
  let updated = 0;
  const alerts = [];

  for (const file of files) {
    const fp = path.join(serversDir, file);
    const raw = await fs.readFile(fp, 'utf8');
    const data = yaml.load(raw);
    if (!data?.officialRegistryName) continue;

    checked++;
    const res = await fetchOfficialServer(data.officialRegistryName);
    if (!res.ok) {
      alerts.push(`⚠️  ${file} (${data.officialRegistryName}): ${res.error}`);
      continue;
    }

    const srv = res.payload.server;
    const officialMeta = res.payload._meta?.['io.modelcontextprotocol.registry/official'];
    const changes = [];

    if (srv.version && srv.version !== data.version) {
      changes.push(`version ${data.version || 'none'} -> ${srv.version}`);
      data.version = srv.version;
    }

    const bestIcon = pickBestIcon(srv.icons);
    if (!data.icon && bestIcon) {
      changes.push(`icon added`);
      data.icon = bestIcon;
    }

    if (!data.homepage && srv.websiteUrl && srv.websiteUrl !== data.url) {
      changes.push(`homepage added`);
      data.homepage = srv.websiteUrl;
    }

    if (officialMeta?.status && officialMeta.status !== 'active' && data.status === 'active') {
      alerts.push(`🚨 ${file} (${data.officialRegistryName}): upstream status is "${officialMeta.status}"!`);
    }

    if (changes.length > 0) {
      console.log(`✨ ${file}: ${changes.join(', ')}`);
      if (write) {
        ServerSchema.parse(data);
        await fs.writeFile(fp, yaml.dump(data, { lineWidth: 100, noRefs: true }));
      }
      updated++;
    }
  }

  console.log(`\n📊 Sync summary: checked ${checked} linked servers, ${updated} with updates.`);
  if (alerts.length > 0) {
    console.log('\nAlerts:');
    for (const a of alerts) console.log(`  ${a}`);
  }
  return { checked, updated, alerts };
}

function parseCliArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const mode = args._[0] === 'import' || args.batch || args.import ? 'import' : 'sync';

  if (mode === 'sync') {
    await syncExistingServers({ write: Boolean(args.write) });
    return;
  }

  if (args.batch) {
    const manifest = JSON.parse(await fs.readFile(args.batch, 'utf8'));
    let okCount = 0;
    let skipCount = 0;
    let failCount = 0;

    for (const item of manifest) {
      const outPath = path.join(SERVERS_DIR, `${item.id}.yaml`);
      if (!args.overwrite) {
        try {
          await fs.access(outPath);
          console.log(`⏭️  Skipping existing ${outPath}`);
          skipCount++;
          continue;
        } catch {
          // Doesn't exist yet
        }
      }

      const res = await fetchOfficialServer(item.registryName);
      if (!res.ok) {
        console.error(`❌ Failed to fetch ${item.registryName}: ${res.error}`);
        failCount++;
        continue;
      }
      try {
        const entry = convertOfficialToRegistryEntry(res.payload, item);
        await fs.writeFile(outPath, yaml.dump(entry, { lineWidth: 100, noRefs: true }));
        console.log(`✅ Imported ${entry.name} (${item.registryName}) -> ${outPath}`);
        okCount++;
      } catch (err) {
        console.error(`❌ Invalid conversion for ${item.registryName}: ${err.message}`);
        failCount++;
      }
    }
    console.log(`\n🎉 Batch import done: ${okCount} imported, ${skipCount} skipped, ${failCount} failed.`);
    if (failCount > 0) process.exit(1);
    return;
  }

  const registryName = args._[0] === 'import' ? args._[1] : args._[0];
  if (!registryName) {
    console.error('Usage:\n  npm run sync [-- --write]\n  npm run import -- <registryName> --id <id> --category <cat> [--official] [--verified] [--featured] [--tags a,b] [--write]');
    process.exit(1);
  }

  if (args.category && !CATEGORY_IDS.includes(args.category)) {
    console.error(`Invalid category "${args.category}". Valid categories:\n  ${CATEGORY_IDS.join(', ')}`);
    process.exit(1);
  }

  const res = await fetchOfficialServer(registryName);
  if (!res.ok) {
    console.error(`❌ ${res.error}`);
    process.exit(1);
  }

  const entry = convertOfficialToRegistryEntry(res.payload, {
    id: args.id,
    name: args.name,
    author: args.author,
    category: args.category || 'other',
    tags: args.tags ? args.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
    official: Boolean(args.official),
    verified: Boolean(args.verified),
    featured: Boolean(args.featured),
  });

  const yamlStr = yaml.dump(entry, { lineWidth: 100, noRefs: true });
  if (args.write) {
    const outPath = path.join(SERVERS_DIR, `${entry.id}.yaml`);
    await fs.writeFile(outPath, yamlStr);
    console.log(`✅ Wrote ${outPath}`);
  } else {
    console.log(yamlStr);
    console.log('💡 Pass --write to save this file to servers/');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
