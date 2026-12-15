/**
 * Utility functions for the MCP Registry
 */

import { LEGACY_CATEGORY_MAP, CATEGORY_IDS } from '../schemas/server-entry.js';

/**
 * Get current Unix timestamp in seconds
 * @returns {number}
 */
export function getCurrentTimestamp() {
  return Math.floor(Date.now() / 1000);
}

/**
 * Validate if a string is a valid server ID (alphanumeric and underscores only, min 3 chars)
 * @param {string} id
 * @returns {boolean}
 */
export function isValidServerId(id) {
  return /^[a-zA-Z0-9_]{3,}$/.test(id);
}

/**
 * Sanitize a string to create a valid server ID
 * @param {string} name
 * @returns {string}
 */
export function sanitizeToId(name) {
  return name
    .replace(/[^a-zA-Z0-9_\s-]/g, '')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Normalize a legacy or mixed-case category string into a canonical category ID.
 * @param {string} category
 * @returns {string}
 */
export function normalizeCategory(category) {
  if (!category) return 'other';
  if (CATEGORY_IDS.includes(category)) return category;
  if (LEGACY_CATEGORY_MAP[category]) return LEGACY_CATEGORY_MAP[category];
  const lower = category.toLowerCase().trim();
  if (CATEGORY_IDS.includes(lower)) return lower;
  if (LEGACY_CATEGORY_MAP[lower]) return LEGACY_CATEGORY_MAP[lower];
  return 'other';
}

/**
 * Heuristic check for whether a parameter key represents a secret credential.
 * @param {string} key
 * @returns {boolean}
 */
export function isLikelySecretKey(key) {
  if (/(_TOKENS$|TOKENS_|TOKEN_LIMIT|MAX_TOKENS|MIN_TOKENS|MINIMUM_TOKENS)/i.test(key)) {
    return false;
  }
  return /(TOKEN|API_KEY|ACCESS_KEY|SECRET|PASSWORD|PASSWD|AUTH_KEY|AUTH_TOKEN|CREDENTIAL|PRIVATE_KEY|COOKIE|SIGNING|_KEY$|^KEY$)/i.test(key);
}

/**
 * Extract GitHub owner/repo (and whether it points to a monorepo subfolder) from a URL.
 * @param {string} url
 * @returns {{ owner: string, repo: string, subfolder: string | null } | null}
 */
export function parseGitHubUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== 'github.com' && parsed.hostname.toLowerCase() !== 'www.github.com') {
      return null;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    let subfolder = null;
    if ((parts[2] === 'tree' || parts[2] === 'blob') && parts.length >= 5) {
      subfolder = parts.slice(4).join('/');
    }
    return { owner, repo, subfolder };
  } catch {
    return null;
  }
}

/**
 * Extract an npm package name from an installation's JSON config (npx / npm exec).
 * @param {string} configStr
 * @returns {string | null}
 */
export function extractNpmPackage(configStr) {
  try {
    const cfg = JSON.parse(configStr);
    if (!cfg.command || !Array.isArray(cfg.args)) return null;
    const cmd = cfg.command.toLowerCase();
    if (cmd === 'cmd' || cmd === 'cmd.exe') {
      if (!cfg.args.some((a) => typeof a === 'string' && a.toLowerCase() === 'npx')) {
        return null;
      }
    } else if (cmd !== 'npx' && cmd !== 'npx.cmd') {
      return null;
    }
    for (const arg of cfg.args) {
      if (typeof arg !== 'string') continue;
      if (arg === '/c' || arg === 'npx' || arg === '-y' || arg === '--yes' || arg === '-p' || arg === '--package') continue;
      if (arg.startsWith('-') || arg.includes('${')) continue;
      // Strip version suffix like @scope/pkg@latest or pkg@1.2.3
      const pkg = arg.replace(/(?<!^)@[^@]+$/, '');
      if (/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(pkg)) {
        return pkg;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extract a PyPI package name from an installation's JSON config (uvx / pip / python -m).
 * @param {string} configStr
 * @returns {string | null}
 */
export function extractPyPiPackage(configStr) {
  try {
    const cfg = JSON.parse(configStr);
    if (!cfg.command || !Array.isArray(cfg.args)) return null;
    const cmd = cfg.command.toLowerCase();
    if (cmd === 'uvx') {
      for (let i = 0; i < cfg.args.length; i++) {
        const arg = cfg.args[i];
        if (typeof arg !== 'string') continue;
        if (arg === '--from' && cfg.args[i + 1]) {
          return cfg.args[i + 1].split(/[=<>!@]/)[0];
        }
        if (arg.startsWith('-') || arg.includes('${')) continue;
        return arg.split(/[=<>!@]/)[0];
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extract an OCI/Docker image name from a docker run config.
 * @param {string} configStr
 * @returns {string | null}
 */
export function extractDockerImage(configStr) {
  try {
    const cfg = JSON.parse(configStr);
    if (cfg.command !== 'docker' || !Array.isArray(cfg.args)) return null;
    const args = cfg.args;
    let skipNext = false;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (skipNext) {
        skipNext = false;
        continue;
      }
      if (arg === 'run') continue;
      if (['-e', '--env', '-v', '--volume', '-p', '--publish', '--mount', '--network', '--name', '-w', '--workdir', '-u', '--user'].includes(arg)) {
        skipNext = true;
        continue;
      }
      if (arg.startsWith('-') || arg.includes('${')) continue;
      return arg;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Convert an enriched registry server entry to the Official MCP Registry v0.1 subregistry shape
 * (compatible with https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json).
 * @param {object} server
 * @returns {object}
 */
export function toOfficialSubregistryEntry(server) {
  const packages = [];
  const remotes = [];

  for (const inst of server.installations || []) {
    let cfg;
    try {
      cfg = JSON.parse(inst.config);
    } catch {
      continue;
    }

    if (cfg.url) {
      const transportType = (inst.transports && inst.transports.includes('streamable-http'))
        ? 'streamable-http'
        : (cfg.type === 'sse' || (inst.transports && inst.transports.includes('sse')))
          ? 'sse'
          : 'streamable-http';

      const remote = { type: transportType, url: cfg.url };
      if (cfg.headers && Object.keys(cfg.headers).length > 0) {
        remote.headers = Object.entries(cfg.headers).map(([name, value]) => ({
          name,
          value,
          isRequired: true,
          isSecret: isLikelySecretKey(name),
        }));
      }
      if (!remotes.some((r) => r.url === remote.url && r.type === remote.type)) {
        remotes.push(remote);
      }
      continue;
    }

    const envVars = (inst.parameters || [])
      .filter((p) => cfg.env && Object.values(cfg.env).some((v) => typeof v === 'string' && v.includes(`\${${p.key}}`)))
      .map((p) => ({
        name: p.key,
        description: p.description || p.name,
        isRequired: p.required !== false,
        isSecret: p.secret ?? isLikelySecretKey(p.key),
      }));

    const npmPkg = extractNpmPackage(inst.config);
    if (npmPkg && !packages.some((p) => p.registryType === 'npm' && p.identifier === npmPkg)) {
      packages.push({
        registryType: 'npm',
        identifier: npmPkg,
        ...(server.version ? { version: server.version } : {}),
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
        ...(envVars.length > 0 ? { environmentVariables: envVars } : {}),
      });
      continue;
    }

    const pypiPkg = extractPyPiPackage(inst.config);
    if (pypiPkg && !packages.some((p) => p.registryType === 'pypi' && p.identifier === pypiPkg)) {
      packages.push({
        registryType: 'pypi',
        identifier: pypiPkg,
        ...(server.version ? { version: server.version } : {}),
        runtimeHint: 'uvx',
        transport: { type: 'stdio' },
        ...(envVars.length > 0 ? { environmentVariables: envVars } : {}),
      });
      continue;
    }

    const dockerImg = extractDockerImage(inst.config);
    if (dockerImg && !packages.some((p) => p.registryType === 'oci' && p.identifier === dockerImg)) {
      packages.push({
        registryType: 'oci',
        identifier: dockerImg,
        transport: { type: 'stdio' },
        ...(envVars.length > 0 ? { environmentVariables: envVars } : {}),
      });
    }
  }

  const gh = parseGitHubUrl(server.url);
  const officialEntry = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: server.officialRegistryName || `io.github.ravitemer.mcp-registry/${server.id}`,
    title: server.name,
    description: server.description,
    version: server.version || '1.0.0',
    ...(server.homepage ? { websiteUrl: server.homepage } : {}),
    ...(gh
      ? {
          repository: {
            url: `https://github.com/${gh.owner}/${gh.repo}`,
            source: 'github',
            ...(gh.subfolder ? { subfolder: gh.subfolder } : {}),
          },
        }
      : {}),
    ...(server.icon ? { icons: [{ src: server.icon }] } : {}),
    ...(packages.length > 0 ? { packages } : {}),
    ...(remotes.length > 0 ? { remotes } : {}),
  };

  return {
    server: officialEntry,
    _meta: {
      'io.github.ravitemer/mcp-registry': {
        id: server.id,
        author: server.author,
        category: server.category,
        tags: server.tags,
        official: Boolean(server.official),
        verified: Boolean(server.verified),
        featured: Boolean(server.featured),
        sponsored: Boolean(server.sponsored),
        status: server.status || 'active',
        ...(server.stars !== undefined ? { stars: server.stars } : {}),
        ...(server.npmDownloads !== undefined ? { npmDownloads: server.npmDownloads } : {}),
      },
    },
  };
}
