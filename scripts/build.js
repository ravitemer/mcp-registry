import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import {
  CATEGORIES,
  REGISTRY_VERSION,
  SCHEMA_VERSION,
  ServerSchema,
} from '../schemas/server-entry.js';
import {
  getCurrentTimestamp,
  isLikelySecretKey,
  parseGitHubUrl,
  toOfficialSubregistryEntry,
} from './utils.js';

const DEFAULT_SERVERS_DIR = 'servers';
const DEFAULT_ENRICHMENT_FILE = process.env.ENRICHMENT_FILE || 'public/enrichment.json';
const DEFAULT_DIST_DIR = 'dist';

async function loadEnrichmentData(enrichmentFile, log) {
  try {
    const content = await fs.readFile(enrichmentFile, 'utf-8');
    return JSON.parse(content);
  } catch {
    // Fallback to public/enrichment.json if custom path wasn't found
    if (enrichmentFile !== 'public/enrichment.json') {
      try {
        const fallback = await fs.readFile('public/enrichment.json', 'utf-8');
        return JSON.parse(fallback);
      } catch {
        // Ignore
      }
    }
    log('⚠️  No enrichment data found, using defaults');
    return { servers: {} };
  }
}

/**
 * Fill additive defaults for parameters (e.g., auto-flag secret keys if unspecified)
 * while keeping the entry 100% compatible with mcphub.nvim.
 */
function hydrateServer(validatedServer, enrichment = {}) {
  const installations = validatedServer.installations.map((inst) => {
    let cfg = {};
    try {
      cfg = JSON.parse(inst.config);
    } catch {
      cfg = {};
    }

    const parameters = inst.parameters?.map((param) => ({
      ...param,
      secret: param.secret ?? isLikelySecretKey(param.key),
    }));

    // Infer auth type when not explicitly set
    let auth = inst.auth;
    if (!auth) {
      const hasSecretParam = (parameters || []).some((p) => p.secret);
      const hasAuthHeader =
        cfg.headers &&
        Object.keys(cfg.headers).some((k) => /^(authorization|x-api-key|api-key)$/i.test(k));
      if (hasSecretParam) {
        auth = hasAuthHeader ? 'custom-header' : 'api-key';
      } else if (cfg.url && !hasAuthHeader && (!parameters || parameters.length === 0)) {
        auth = 'none';
      } else {
        auth = 'none';
      }
    }

    return {
      ...inst,
      auth,
      ...(parameters ? { parameters } : {}),
    };
  });

  const gh = parseGitHubUrl(validatedServer.url);
  const icon = validatedServer.icon || enrichment.icon || (gh ? `https://github.com/${gh.owner}.png?size=128` : undefined);
  const license = validatedServer.license || enrichment.license || undefined;

  const merged = {
    ...validatedServer,
    ...(icon ? { icon } : {}),
    ...(license ? { license } : {}),
    installations,
    ...(enrichment.stars !== undefined ? { stars: enrichment.stars } : {}),
    ...(enrichment.lastCommit !== undefined ? { lastCommit: enrichment.lastCommit } : {}),
    ...(enrichment.updatedAt !== undefined ? { updatedAt: enrichment.updatedAt } : {}),
    ...(enrichment.npmDownloads !== undefined ? { npmDownloads: enrichment.npmDownloads } : {}),
    ...(enrichment.repoArchived !== undefined ? { repoArchived: enrichment.repoArchived } : {}),
    ...(gh?.subfolder ? { isMonorepo: true } : {}),
  };

  return merged;
}

/**
 * Build the registry artifacts into distDir.
 * Emits:
 * - registry.json        (100% backward-compatible with mcphub.nvim + new additive fields)
 * - registry.min.json    (minified for low-bandwidth clients)
 * - servers/<id>.json    (individual per-server JSON documents)
 * - v0.1/servers.json    (Official MCP Registry v0.1 subregistry format export)
 */
export async function buildRegistry(options = {}) {
  const serversDir = options.serversDir || DEFAULT_SERVERS_DIR;
  const enrichmentFile = options.enrichmentFile || DEFAULT_ENRICHMENT_FILE;
  const distDir = options.distDir || DEFAULT_DIST_DIR;
  const silent = Boolean(options.silent);
  const log = silent ? () => {} : console.log;

  log('🚀 Starting MCP Registry build...');

  await fs.mkdir(distDir, { recursive: true });
  await fs.mkdir(path.join(distDir, 'servers'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'v0.1'), { recursive: true });

  const enrichmentData = await loadEnrichmentData(enrichmentFile, log);
  const serverFiles = (await fs.readdir(serversDir)).sort();
  const servers = [];

  for (const file of serverFiles) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) {
      continue;
    }

    const filePath = path.join(serversDir, file);
    const content = await fs.readFile(filePath, 'utf-8');
    const data = yaml.load(content);

    try {
      const validatedServer = ServerSchema.parse(data);
      const enrichedServer = hydrateServer(
        validatedServer,
        enrichmentData.servers?.[validatedServer.id] || {}
      );
      servers.push(enrichedServer);
    } catch (error) {
      const msg = error.errors
        ? error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ')
        : error.message;
      throw new Error(`Invalid data in ${file}: ${msg}`);
    }
  }

  const sortedServers = servers.sort((a, b) => a.name.localeCompare(b.name));

  // Build category summary with counts
  const counts = {};
  for (const s of sortedServers) {
    counts[s.category] = (counts[s.category] || 0) + 1;
  }
  const categories = CATEGORIES.map((c) => ({
    ...c,
    count: counts[c.id] || 0,
  }));

  const generatedAt = getCurrentTimestamp();

  const registry = {
    version: REGISTRY_VERSION,
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    totalServers: sortedServers.length,
    categories,
    servers: sortedServers,
  };

  // Write main registry.json and minified registry.min.json
  const outputFile = path.join(distDir, 'registry.json');
  await fs.writeFile(outputFile, JSON.stringify(registry, null, 2));
  await fs.writeFile(path.join(distDir, 'registry.min.json'), JSON.stringify(registry));

  // Write individual server files
  await Promise.all(
    sortedServers.map((server) =>
      fs.writeFile(
        path.join(distDir, 'servers', `${server.id}.json`),
        JSON.stringify(server, null, 2)
      )
    )
  );

  // Write Official MCP Registry v0.1 compatible static subregistry export
  const subregistry = {
    servers: sortedServers.map((s) => toOfficialSubregistryEntry(s)),
    metadata: {
      count: sortedServers.length,
      generatedAt,
      source: 'https://ravitemer.github.io/mcp-registry/',
    },
  };
  await fs.writeFile(
    path.join(distDir, 'v0.1', 'servers.json'),
    JSON.stringify(subregistry, null, 2)
  );

  log(`🎉 Build successful!`);
  log(`📊 Registry written to ${outputFile}`);
  log(`📈 Total servers: ${sortedServers.length} (${sortedServers.filter((s) => s.official).length} official, ${sortedServers.filter((s) => s.status === 'active').length} active)`);
  log(`🏷️  Active categories: ${categories.filter((c) => c.count > 0).length}/${categories.length}`);

  return registry;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await buildRegistry();
  } catch (error) {
    console.error('💥 Build failed:', error.message);
    process.exit(1);
  }
}
