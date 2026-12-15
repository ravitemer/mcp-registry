import { describe, it, expect } from 'vitest';
import {
  getCurrentTimestamp,
  isValidServerId,
  sanitizeToId,
  normalizeCategory,
  isLikelySecretKey,
  parseGitHubUrl,
  extractNpmPackage,
  extractPyPiPackage,
  extractDockerImage,
  toOfficialSubregistryEntry,
} from '../scripts/utils.js';

describe('Utils', () => {
  describe('getCurrentTimestamp', () => {
    it('returns a valid Unix timestamp in seconds', () => {
      const ts = getCurrentTimestamp();
      expect(typeof ts).toBe('number');
      expect(ts).toBeGreaterThan(1700000000);
    });
  });

  describe('isValidServerId', () => {
    it('accepts valid alphanumeric+underscore IDs', () => {
      expect(isValidServerId('filesystem')).toBe(true);
      expect(isValidServerId('brave_search')).toBe(true);
      expect(isValidServerId('my_server_123')).toBe(true);
    });

    it('rejects short or invalid IDs', () => {
      expect(isValidServerId('fs')).toBe(false);
      expect(isValidServerId('file-system')).toBe(false);
      expect(isValidServerId('file.system')).toBe(false);
      expect(isValidServerId('')).toBe(false);
    });
  });

  describe('sanitizeToId', () => {
    it('converts display names to valid IDs', () => {
      expect(sanitizeToId('File System')).toBe('File_System');
      expect(sanitizeToId('brave-search')).toBe('brave_search');
      expect(sanitizeToId('___test___')).toBe('test');
    });
  });

  describe('normalizeCategory', () => {
    it('maps legacy categories to canonical categories', () => {
      expect(normalizeCategory('development')).toBe('developer-tools');
      expect(normalizeCategory('Messaging')).toBe('communication');
      expect(normalizeCategory('database-management')).toBe('databases');
      expect(normalizeCategory('web-scraping')).toBe('search-and-web');
      expect(normalizeCategory('databases')).toBe('databases');
      expect(normalizeCategory('unknown-thing')).toBe('other');
    });
  });

  describe('isLikelySecretKey', () => {
    it('identifies sensitive env keys and leaves non-secrets alone', () => {
      expect(isLikelySecretKey('GITHUB_PERSONAL_ACCESS_TOKEN')).toBe(true);
      expect(isLikelySecretKey('STRIPE_API_KEY')).toBe(true);
      expect(isLikelySecretKey('DB_PASSWORD')).toBe(true);
      expect(isLikelySecretKey('ALLOWED_DIR')).toBe(false);
      expect(isLikelySecretKey('DEFAULT_MINIMUM_TOKENS')).toBe(false);
      expect(isLikelySecretKey('TIMEZONE')).toBe(false);
    });
  });

  describe('parseGitHubUrl', () => {
    it('extracts owner, repo, and optional subfolder', () => {
      expect(parseGitHubUrl('https://github.com/github/github-mcp-server')).toEqual({
        owner: 'github',
        repo: 'github-mcp-server',
        subfolder: null,
      });
      expect(
        parseGitHubUrl('https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem')
      ).toEqual({
        owner: 'modelcontextprotocol',
        repo: 'servers',
        subfolder: 'src/filesystem',
      });
      expect(parseGitHubUrl('https://example.com/docs')).toBeNull();
    });
  });

  describe('package extractors', () => {
    it('extracts npm packages from npx configs', () => {
      expect(
        extractNpmPackage('{"command":"npx","args":["-y","@upstash/context7-mcp@latest"]}')
      ).toBe('@upstash/context7-mcp');
      expect(
        extractNpmPackage('{"command":"npx","args":["-y","firecrawl-mcp"]}')
      ).toBe('firecrawl-mcp');
    });

    it('extracts PyPI packages from uvx configs', () => {
      expect(extractPyPiPackage('{"command":"uvx","args":["mcp-server-fetch"]}')).toBe(
        'mcp-server-fetch'
      );
      expect(
        extractPyPiPackage('{"command":"uvx","args":["--from","awslabs.aws-documentation-mcp-server","server"]}')
      ).toBe('awslabs.aws-documentation-mcp-server');
    });

    it('extracts Docker images from docker run configs', () => {
      expect(
        extractDockerImage(
          '{"command":"docker","args":["run","-i","--rm","-e","TOKEN","ghcr.io/github/github-mcp-server"]}'
        )
      ).toBe('ghcr.io/github/github-mcp-server');
    });
  });

  describe('toOfficialSubregistryEntry', () => {
    it('converts a curated server into Official MCP Registry v0.1 format', () => {
      const entry = toOfficialSubregistryEntry({
        id: 'supabase',
        name: 'Supabase',
        description: 'Official Supabase MCP server',
        author: 'Supabase',
        url: 'https://github.com/supabase/mcp',
        homepage: 'https://supabase.com/mcp',
        officialRegistryName: 'com.supabase/mcp',
        version: '0.21.0',
        category: 'databases',
        tags: ['supabase', 'postgres'],
        official: true,
        verified: true,
        featured: true,
        status: 'active',
        stars: 1200,
        installations: [
          {
            name: 'Remote',
            config: '{"url":"https://mcp.supabase.com/mcp"}',
            transports: ['streamable-http'],
          },
          {
            name: 'NPX',
            config: '{"command":"npx","args":["-y","@supabase/mcp-server-supabase"],"env":{"SUPABASE_ACCESS_TOKEN":"${SUPABASE_ACCESS_TOKEN}"}}',
            parameters: [{ name: 'Token', key: 'SUPABASE_ACCESS_TOKEN', required: true, secret: true }],
            transports: ['stdio'],
          },
        ],
      });

      expect(entry.server.name).toBe('com.supabase/mcp');
      expect(entry.server.remotes).toHaveLength(1);
      expect(entry.server.remotes[0].url).toBe('https://mcp.supabase.com/mcp');
      expect(entry.server.packages).toHaveLength(1);
      expect(entry.server.packages[0].identifier).toBe('@supabase/mcp-server-supabase');
      expect(entry._meta['io.github.ravitemer/mcp-registry'].official).toBe(true);
    });
  });
});
