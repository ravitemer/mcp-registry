import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import yaml from 'js-yaml';
import { validateRegistry } from '../scripts/validate.js';
import { buildRegistry } from '../scripts/build.js';

const TEST_ROOT = 'test/.tmp-fixtures';
const TEST_SERVERS_DIR = path.join(TEST_ROOT, 'servers');
const TEST_DIST_DIR = path.join(TEST_ROOT, 'dist');
const TEST_ENRICHMENT_FILE = path.join(TEST_ROOT, 'enrichment.json');

describe('Registry Build & Validation Pipeline', () => {
  beforeEach(async () => {
    await fs.mkdir(TEST_SERVERS_DIR, { recursive: true });
    await fs.mkdir(TEST_DIST_DIR, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(TEST_ROOT, { recursive: true, force: true });
  });

  it('validates and builds registry.json, registry.min.json, per-server files, and v0.1 subregistry', async () => {
    const serverA = {
      id: 'acme_cloud',
      name: 'Acme Cloud',
      description: 'Official Acme Cloud MCP server',
      author: 'Acme',
      url: 'https://github.com/acme/mcp-server',
      homepage: 'https://acme.dev/mcp',
      officialRegistryName: 'com.acme/mcp',
      category: 'cloud-infrastructure',
      tags: ['cloud', 'deploy'],
      official: true,
      verified: true,
      featured: true,
      installations: [
        {
          name: 'Remote (OAuth)',
          config: JSON.stringify({ url: 'https://mcp.acme.dev/mcp' }),
          transports: ['streamable-http'],
          auth: 'oauth',
          recommended: true,
        },
        {
          name: 'NPX',
          config: JSON.stringify({
            command: 'npx',
            args: ['-y', '@acme/mcp-server'],
            env: { ACME_API_KEY: '${ACME_API_KEY}' },
          }),
          parameters: [{ name: 'API Key', key: 'ACME_API_KEY', required: true }],
          transports: ['stdio'],
        },
      ],
    };

    const serverB = {
      id: 'legacy_acme',
      name: 'Legacy Acme',
      description: 'Archived predecessor to Acme Cloud',
      author: 'Community',
      url: 'https://github.com/acme/old-mcp',
      category: 'cloud-infrastructure',
      tags: ['legacy'],
      status: 'archived',
      replacedBy: 'acme_cloud',
      deprecationNotice: 'Use official acme_cloud instead',
      installations: [
        {
          name: 'NPX',
          config: JSON.stringify({ command: 'npx', args: ['-y', 'old-acme-mcp'] }),
          transports: ['stdio'],
        },
      ],
    };

    await fs.writeFile(path.join(TEST_SERVERS_DIR, 'acme_cloud.yaml'), yaml.dump(serverA));
    await fs.writeFile(path.join(TEST_SERVERS_DIR, 'legacy_acme.yaml'), yaml.dump(serverB));
    await fs.writeFile(
      TEST_ENRICHMENT_FILE,
      JSON.stringify({
        version: '1.1.0',
        lastUpdated: 1777795243,
        servers: {
          acme_cloud: { stars: 4200, lastCommit: 1777795000, npmDownloads: 15000, updatedAt: 1777795243 },
        },
      })
    );

    const validation = await validateRegistry({ serversDir: TEST_SERVERS_DIR, silent: true });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);

    const registry = await buildRegistry({
      serversDir: TEST_SERVERS_DIR,
      enrichmentFile: TEST_ENRICHMENT_FILE,
      distDir: TEST_DIST_DIR,
      silent: true,
    });

    // Backward-compatible contract required by mcphub.nvim (src/marketplace.js)
    expect(registry.version).toBe('1.0.0');
    expect(registry.schemaVersion).toBe('1.1.0');
    expect(typeof registry.generatedAt).toBe('number');
    expect(registry.totalServers).toBe(2);
    expect(registry.servers).toHaveLength(2);

    const acme = registry.servers.find((s) => s.id === 'acme_cloud');
    expect(acme.stars).toBe(4200);
    expect(acme.npmDownloads).toBe(15000);
    expect(acme.icon).toBe('https://github.com/acme.png?size=128');
    // config stays a JSON string (mcphub.nvim calls vim.json.decode on it)
    expect(typeof acme.installations[0].config).toBe('string');
    expect(acme.installations[1].parameters[0].secret).toBe(true);

    // Check emitted output artifacts
    const minJson = JSON.parse(await fs.readFile(path.join(TEST_DIST_DIR, 'registry.min.json'), 'utf8'));
    expect(minJson.totalServers).toBe(2);

    const singleServer = JSON.parse(
      await fs.readFile(path.join(TEST_DIST_DIR, 'servers', 'acme_cloud.json'), 'utf8')
    );
    expect(singleServer.id).toBe('acme_cloud');

    const subregistry = JSON.parse(
      await fs.readFile(path.join(TEST_DIST_DIR, 'v0.1', 'servers.json'), 'utf8')
    );
    expect(subregistry.servers).toHaveLength(2);
    expect(subregistry.servers[0].server.$schema).toContain('server.schema.json');
  });

  it('catches duplicate IDs, duplicate names, broken replacedBy, and invalid MCP configs', async () => {
    const base = {
      id: 'dup_server',
      name: 'Same Name',
      description: 'Test',
      author: 'Test',
      url: 'https://github.com/test/a',
      category: 'other',
      tags: ['test'],
      installations: [{ name: 'NPX', config: '{"command":"npx","args":["a"]}', transports: ['stdio'] }],
    };

    const broken = {
      ...base,
      id: 'broken_ref',
      name: 'same name', // case-insensitive duplicate
      status: 'archived',
      replacedBy: 'does_not_exist',
      installations: [{ name: 'Bad', config: '{"foo":"bar"}', transports: ['stdio'] }],
    };

    await fs.writeFile(path.join(TEST_SERVERS_DIR, 'a.yaml'), yaml.dump(base));
    await fs.writeFile(path.join(TEST_SERVERS_DIR, 'b.yaml'), yaml.dump(broken));

    const result = await validateRegistry({ serversDir: TEST_SERVERS_DIR, silent: true });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('Duplicate name'))).toBe(true);
    expect(result.errors.some((e) => e.includes('does not match any server id'))).toBe(true);
    expect(result.errors.some((e) => e.includes('must include either "command"'))).toBe(true);
  });

  it('validates the actual production servers/ directory with zero errors', async () => {
    const result = await validateRegistry({ serversDir: 'servers', silent: true });
    expect(result.valid).toBe(true);
    expect(result.servers.length).toBeGreaterThanOrEqual(37);
  });
});
