import { describe, it, expect } from 'vitest';
import {
  CATEGORIES,
  CATEGORY_IDS,
  ParameterSchema,
  InstallationSchema,
  ServerSchema,
} from '../schemas/server-entry.js';

describe('Schemas', () => {
  describe('CATEGORIES', () => {
    it('exports unique canonical category IDs', () => {
      expect(CATEGORIES.length).toBeGreaterThanOrEqual(10);
      expect(new Set(CATEGORY_IDS).size).toBe(CATEGORY_IDS.length);
    });
  });

  describe('ParameterSchema', () => {
    it('validates a complete parameter including secret/default/choices', () => {
      const validParameter = {
        name: 'API Key',
        key: 'API_KEY',
        description: 'Your API key',
        placeholder: 'sk-1234567890',
        required: true,
        secret: true,
      };
      expect(() => ParameterSchema.parse(validParameter)).not.toThrow();
    });

    it('sets default for required field', () => {
      const result = ParameterSchema.parse({ name: 'API Key', key: 'API_KEY' });
      expect(result.required).toBe(true);
    });

    it('rejects invalid keys and empty fields', () => {
      expect(() => ParameterSchema.parse({})).toThrow();
      expect(() => ParameterSchema.parse({ name: '' })).toThrow();
      expect(() => ParameterSchema.parse({ name: 'Test', key: 'lowercase_key' })).toThrow();
    });
  });

  describe('InstallationSchema', () => {
    it('validates stdio and remote installations with modern fields', () => {
      const stdioInst = {
        name: 'NPX',
        description: 'Run using NPX',
        config: '{"command": "npx", "args": ["-y", "example-mcp"]}',
        prerequisites: ['Node.js'],
        transports: ['stdio'],
        auth: 'none',
        recommended: true,
        platforms: ['macos', 'linux', 'windows'],
      };
      expect(() => InstallationSchema.parse(stdioInst)).not.toThrow();

      const remoteInst = {
        name: 'Remote (OAuth)',
        config: '{"url": "https://mcp.example.com/mcp"}',
        transports: ['streamable-http'],
        auth: 'oauth',
        recommended: true,
      };
      expect(() => InstallationSchema.parse(remoteInst)).not.toThrow();
    });

    it('rejects missing or unused ${VAR} parameter bindings', () => {
      expect(() =>
        InstallationSchema.parse({
          name: 'Missing param',
          config: '{"command": "npx", "env": {"TOKEN": "${TOKEN}"}}',
        })
      ).toThrow();

      expect(() =>
        InstallationSchema.parse({
          name: 'Unused param',
          config: '{"command": "npx", "args": ["test"]}',
          parameters: [{ name: 'Unused', key: 'UNUSED' }],
        })
      ).toThrow();
    });

    it('rejects duplicate parameter keys in one installation', () => {
      expect(() =>
        InstallationSchema.parse({
          name: 'Dupes',
          config: '{"env": {"A": "${API_KEY}"}}',
          parameters: [
            { name: 'Key 1', key: 'API_KEY' },
            { name: 'Key 2', key: 'API_KEY' },
          ],
        })
      ).toThrow();
    });

    it('rejects non-object JSON in config', () => {
      expect(() => InstallationSchema.parse({ name: 'Bad', config: '"just a string"' })).toThrow();
      expect(() => InstallationSchema.parse({ name: 'Bad', config: '[1,2,3]' })).toThrow();
      expect(() => InstallationSchema.parse({ name: 'Bad', config: '{invalid' })).toThrow();
    });
  });

  describe('ServerSchema', () => {
    const baseServer = {
      id: 'test_server',
      name: 'Test Server',
      description: 'A test MCP server',
      author: 'Test Org',
      url: 'https://github.com/test/server',
      category: 'developer-tools',
      tags: ['test'],
      installations: [
        {
          name: 'NPX',
          config: '{"command": "npx", "args": ["-y", "test-mcp", "${TEST_PARAM}"]}',
          parameters: [{ name: 'Test Param', key: 'TEST_PARAM' }],
          transports: ['stdio'],
        },
      ],
    };

    it('validates a complete modern server entry', () => {
      const fullServer = {
        ...baseServer,
        homepage: 'https://example.com',
        icon: 'https://example.com/icon.png',
        license: 'MIT',
        version: '1.2.3',
        officialRegistryName: 'com.example/mcp',
        capabilities: ['tools', 'resources'],
        official: true,
        featured: true,
        verified: true,
        sponsored: false,
        status: 'active',
      };
      expect(() => ServerSchema.parse(fullServer)).not.toThrow();
    });

    it('sets sensible defaults for optional flags', () => {
      const result = ServerSchema.parse(baseServer);
      expect(result.featured).toBe(false);
      expect(result.verified).toBe(false);
      expect(result.official).toBe(false);
      expect(result.sponsored).toBe(false);
      expect(result.status).toBe('active');
    });

    it('rejects unknown categories outside the canonical taxonomy', () => {
      expect(() => ServerSchema.parse({ ...baseServer, category: 'made-up-category' })).toThrow();
    });

    it('enforces description length limit (400 chars)', () => {
      expect(() => ServerSchema.parse({ ...baseServer, description: 'a'.repeat(401) })).toThrow();
    });

    it('prevents archived/deprecated servers from being featured', () => {
      expect(() =>
        ServerSchema.parse({ ...baseServer, status: 'archived', featured: true })
      ).toThrow();
    });

    it('only allows replacedBy on deprecated or archived servers', () => {
      expect(() =>
        ServerSchema.parse({ ...baseServer, status: 'active', replacedBy: 'other_server' })
      ).toThrow();
      expect(() =>
        ServerSchema.parse({
          ...baseServer,
          status: 'archived',
          replacedBy: 'other_server',
          deprecationNotice: 'Moved to official vendor server',
        })
      ).not.toThrow();
    });

    it('validates reverse-DNS officialRegistryName format', () => {
      expect(() =>
        ServerSchema.parse({ ...baseServer, officialRegistryName: 'not-reverse-dns' })
      ).toThrow();
      expect(() =>
        ServerSchema.parse({ ...baseServer, officialRegistryName: 'com.supabase/mcp' })
      ).not.toThrow();
    });
  });
});
