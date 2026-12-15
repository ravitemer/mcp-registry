import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { ServerSchema } from '../schemas/server-entry.js';
import { extractNpmPackage, getCurrentTimestamp, parseGitHubUrl } from './utils.js';

const DEFAULT_SERVERS_DIR = 'servers';
const DEFAULT_ENRICHMENT_FILE = 'public/enrichment.json';

const API_CONFIG = {
  CONCURRENCY: 8,
  REQUEST_DELAY_MS: 80,
  MAX_RETRIES: 2,
  TIMEOUT_MS: 10000,
};

function getGitHubToken() {
  return process.env.GITHUB_TOKEN || process.env.GITHUB_PAT || null;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_CONFIG.TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkRateLimit(token) {
  try {
    const headers = {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'mcp-registry-enricher',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetchWithTimeout('https://api.github.com/rate_limit', { headers });
    if (response.ok) {
      const data = await response.json();
      const { remaining, limit, reset } = data.rate;
      const resetTime = new Date(reset * 1000);
      console.log(`📊 GitHub API Rate Limit: ${remaining}/${limit} remaining (resets ${resetTime.toISOString()})`);
      return { remaining, limit, resetTime };
    }
  } catch (error) {
    console.warn('⚠️  Could not check GitHub rate limit:', error.message);
  }
  return { remaining: 60, limit: 60, resetTime: new Date() };
}

async function fetchGitHubRepo(owner, repo, token, retry = 0) {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'mcp-registry-enricher',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const response = await fetchWithTimeout(apiUrl, { headers });
    if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
      return { success: false, rateLimited: true, reason: 'GitHub rate limit exceeded' };
    }
    if (response.status === 404) {
      return { success: false, reason: 'Repository not found or private' };
    }
    if (!response.ok) {
      if (retry < API_CONFIG.MAX_RETRIES && response.status >= 500) {
        await new Promise((r) => setTimeout(r, 1000 * (retry + 1)));
        return fetchGitHubRepo(owner, repo, token, retry + 1);
      }
      return { success: false, reason: `HTTP ${response.status}` };
    }

    const data = await response.json();
    const license =
      data.license?.spdx_id && data.license.spdx_id !== 'NOASSERTION'
        ? data.license.spdx_id
        : undefined;

    return {
      success: true,
      data: {
        stars: data.stargazers_count ?? 0,
        lastCommit: data.pushed_at ? Math.floor(new Date(data.pushed_at).getTime() / 1000) : null,
        repoArchived: Boolean(data.archived),
        ...(license ? { license } : {}),
        ...(data.owner?.avatar_url ? { ownerAvatar: data.owner.avatar_url } : {}),
      },
    };
  } catch (error) {
    if (retry < API_CONFIG.MAX_RETRIES) {
      await new Promise((r) => setTimeout(r, 1000 * (retry + 1)));
      return fetchGitHubRepo(owner, repo, token, retry + 1);
    }
    return { success: false, reason: error.message };
  }
}

async function fetchNpmWeeklyDownloads(pkgName) {
  try {
    const encoded = encodeURIComponent(pkgName);
    const response = await fetchWithTimeout(
      `https://api.npmjs.org/downloads/point/last-week/${encoded}`,
      { headers: { 'User-Agent': 'mcp-registry-enricher' } }
    );
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data.downloads === 'number' ? data.downloads : null;
  } catch {
    return null;
  }
}

async function loadExistingEnrichment(file) {
  try {
    const content = await fs.readFile(file, 'utf-8');
    return JSON.parse(content);
  } catch {
    return { version: '1.1.0', lastUpdated: 0, servers: {} };
  }
}

/**
 * Enrich all valid servers with GitHub repo stats (deduplicated by owner/repo)
 * and npm weekly downloads.
 */
export async function enrichRegistry(options = {}) {
  const serversDir = options.serversDir || DEFAULT_SERVERS_DIR;
  const outputFile = options.outputFile || DEFAULT_ENRICHMENT_FILE;
  const seedFile = options.seedFile || DEFAULT_ENRICHMENT_FILE;

  console.log('🔍 Starting MCP Registry enrichment...');
  const token = getGitHubToken();
  const rateLimit = await checkRateLimit(token);

  const existing = await loadExistingEnrichment(seedFile);
  const serverFiles = (await fs.readdir(serversDir)).sort();
  const servers = [];

  for (const file of serverFiles) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
    const content = await fs.readFile(path.join(serversDir, file), 'utf-8');
    try {
      const parsed = ServerSchema.parse(yaml.load(content));
      servers.push(parsed);
    } catch (error) {
      console.warn(`⚠️  Skipping invalid server file ${file}: ${error.message}`);
    }
  }

  // Deduplicate GitHub repo lookups across monorepos (e.g., modelcontextprotocol/servers, awslabs/mcp)
  const uniqueRepos = new Map();
  for (const s of servers) {
    const gh = parseGitHubUrl(s.url);
    if (gh) {
      const key = `${gh.owner.toLowerCase()}/${gh.repo.toLowerCase()}`;
      if (!uniqueRepos.has(key)) uniqueRepos.set(key, { owner: gh.owner, repo: gh.repo });
    }
  }

  console.log(`📦 ${servers.length} servers across ${uniqueRepos.size} unique GitHub repos`);

  const repoCache = new Map();
  const repoEntries = [...uniqueRepos.entries()];
  const maxRepoRequests = Math.max(0, rateLimit.remaining - 5);

  if (repoEntries.length > maxRepoRequests) {
    console.warn(`⚠️  Rate limit tight (${rateLimit.remaining} remaining for ${repoEntries.length} repos). Preserving cached data for skipped repos.`);
  }

  let ghSuccess = 0;
  let ghFailed = 0;
  let rateLimited = false;

  for (let i = 0; i < repoEntries.length; i += API_CONFIG.CONCURRENCY) {
    if (rateLimited) break;
    const slice = repoEntries.slice(i, i + API_CONFIG.CONCURRENCY);
    await Promise.all(
      slice.map(async ([key, { owner, repo }]) => {
        if (rateLimited) return;
        const result = await fetchGitHubRepo(owner, repo, token);
        if (result.rateLimited) {
          rateLimited = true;
          return;
        }
        if (result.success) {
          repoCache.set(key, result.data);
          ghSuccess++;
        } else {
          ghFailed++;
        }
      })
    );
    await new Promise((r) => setTimeout(r, API_CONFIG.REQUEST_DELAY_MS));
  }

  // Fetch npm weekly downloads for servers with an npx installation
  const npmPackages = new Map();
  for (const s of servers) {
    for (const inst of s.installations) {
      const pkg = extractNpmPackage(inst.config);
      if (pkg) {
        npmPackages.set(s.id, pkg);
        break;
      }
    }
  }

  const npmCache = new Map();
  const npmEntries = [...npmPackages.entries()];
  for (let i = 0; i < npmEntries.length; i += API_CONFIG.CONCURRENCY) {
    const slice = npmEntries.slice(i, i + API_CONFIG.CONCURRENCY);
    await Promise.all(
      slice.map(async ([serverId, pkg]) => {
        const dl = await fetchNpmWeeklyDownloads(pkg);
        if (dl !== null) npmCache.set(serverId, dl);
      })
    );
  }

  const now = getCurrentTimestamp();
  const nextServers = {};

  for (const s of servers) {
    const prev = existing.servers?.[s.id] || {};
    const gh = parseGitHubUrl(s.url);
    const ghKey = gh ? `${gh.owner.toLowerCase()}/${gh.repo.toLowerCase()}` : null;
    const ghData = ghKey ? repoCache.get(ghKey) : null;
    const npmDownloads = npmCache.get(s.id);

    const entry = {
      ...prev,
      ...(ghData
        ? {
            stars: ghData.stars,
            lastCommit: ghData.lastCommit,
            repoArchived: ghData.repoArchived,
            ...(ghData.license ? { license: ghData.license } : {}),
            updatedAt: now,
          }
        : {}),
      ...(npmDownloads !== undefined ? { npmDownloads } : {}),
    };

    if (Object.keys(entry).length > 0) {
      nextServers[s.id] = entry;
    }
  }

  const output = {
    version: '1.1.0',
    lastUpdated: now,
    servers: nextServers,
  };

  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(outputFile, JSON.stringify(output, null, 2));

  console.log(`🎉 Enrichment complete!`);
  console.log(`   GitHub repos fetched: ${ghSuccess} ok, ${ghFailed} failed`);
  console.log(`   npm download stats:   ${npmCache.size}/${npmPackages.size}`);
  console.log(`   Written to:           ${outputFile}`);

  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIdx = process.argv.indexOf('--output');
  const outputFile = outIdx !== -1 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : DEFAULT_ENRICHMENT_FILE;
  await enrichRegistry({ outputFile });
}
