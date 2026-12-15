import fs from 'fs/promises';
import path from 'path';
import readline from 'readline/promises';
import { stdin as input, stdout as output } from 'process';
import yaml from 'js-yaml';
import { CATEGORIES, ServerSchema } from '../schemas/server-entry.js';
import { isLikelySecretKey, sanitizeToId } from './utils.js';
import { convertOfficialToRegistryEntry, fetchOfficialServer } from './sync-official.js';

async function main() {
  const rl = readline.createInterface({ input, output });
  console.log('\n🛠️  MCP Registry — New Server Generator\n');

  try {
    const officialName = (
      await rl.question('Official MCP Registry name (optional, e.g. com.notion/mcp — press Enter to skip): ')
    ).trim();

    if (officialName) {
      console.log(`🔎 Fetching ${officialName} from registry.modelcontextprotocol.io...`);
      const res = await fetchOfficialServer(officialName);
      if (!res.ok) {
        console.error(`❌ Could not fetch ${officialName}: ${res.error}`);
        process.exit(1);
      }

      console.log('\nCategories:');
      CATEGORIES.forEach((c, i) => console.log(`  ${i + 1}. ${c.id} (${c.label})`));
      const catNum = parseInt(await rl.question('\nPick category number [1]: '), 10) || 1;
      const category = CATEGORIES[Math.max(0, Math.min(CATEGORIES.length - 1, catNum - 1))].id;

      const defaultId = sanitizeToId(res.payload.server.title || officialName.split('/').pop()).toLowerCase();
      const id = (await rl.question(`Server ID [${defaultId}]: `)).trim() || defaultId;
      const tagsRaw = (await rl.question('Tags (comma-separated) [mcp]: ')).trim();
      const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : [id, 'mcp'];
      const isOfficial = (await rl.question('First-party official vendor server? (y/N): ')).trim().toLowerCase() === 'y';

      const entry = convertOfficialToRegistryEntry(res.payload, {
        id,
        category,
        tags,
        official: isOfficial,
        verified: isOfficial,
      });

      const outPath = path.join('servers', `${entry.id}.yaml`);
      await fs.writeFile(outPath, yaml.dump(entry, { lineWidth: 100, noRefs: true }));
      console.log(`\n✅ Created ${outPath}! Run "npm run all" to verify.`);
      return;
    }

    const name = (await rl.question('Display Name (e.g. Linear): ')).trim();
    const defaultId = sanitizeToId(name).toLowerCase();
    const id = (await rl.question(`Server ID [${defaultId}]: `)).trim() || defaultId;
    const description = (await rl.question('Short description (<400 chars): ')).trim();
    const author = (await rl.question('Author / Organization: ')).trim();
    const url = (await rl.question('GitHub repo or docs URL: ')).trim();
    const homepage = (await rl.question('Homepage URL (optional, press Enter to skip): ')).trim();

    console.log('\nCategories:');
    CATEGORIES.forEach((c, i) => console.log(`  ${i + 1}. ${c.id} (${c.label})`));
    const catNum = parseInt(await rl.question('\nPick category number [1]: '), 10) || 1;
    const category = CATEGORIES[Math.max(0, Math.min(CATEGORIES.length - 1, catNum - 1))].id;

    const tagsRaw = (await rl.question('Tags (comma-separated): ')).trim();
    const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : [id];

    console.log('\nInstallation type:\n  1. Remote (Streamable HTTP)\n  2. NPX (Node.js)\n  3. UVX (Python)\n  4. Docker');
    const instType = (await rl.question('Choose [1]: ')).trim() || '1';

    let installation;
    if (instType === '1') {
      const remoteUrl = (await rl.question('Remote MCP URL (e.g. https://mcp.example.com/mcp): ')).trim();
      const auth = (await rl.question('Auth type (oauth / api-key / none) [oauth]: ')).trim() || 'oauth';
      if (auth === 'api-key') {
        const keyName = (await rl.question('Env placeholder key [API_KEY]: ')).trim() || 'API_KEY';
        installation = {
          name: 'Remote',
          config: JSON.stringify({ url: remoteUrl, headers: { Authorization: `Bearer \${${keyName}}` } }, null, 2),
          prerequisites: [],
          parameters: [{ name: 'API Key', key: keyName, required: true, secret: true }],
          transports: ['streamable-http'],
          auth: 'custom-header',
          recommended: true,
        };
      } else {
        installation = {
          name: 'Remote',
          config: JSON.stringify({ url: remoteUrl }, null, 2),
          prerequisites: [],
          transports: ['streamable-http'],
          auth: auth === 'none' ? 'none' : 'oauth',
          recommended: true,
        };
      }
    } else {
      const pkg = (await rl.question('Package name or Docker image: ')).trim();
      const envKey = (await rl.question('Required env var name (optional, e.g. API_KEY): ')).trim().toUpperCase();
      const params = envKey
        ? [{ name: envKey.replace(/_/g, ' '), key: envKey, required: true, secret: isLikelySecretKey(envKey) }]
        : undefined;
      const envObj = envKey ? { [envKey]: `\${${envKey}}` } : undefined;

      if (instType === '2') {
        installation = {
          name: 'NPX',
          config: JSON.stringify({ command: 'npx', args: ['-y', pkg], ...(envObj ? { env: envObj } : {}) }, null, 2),
          prerequisites: ['Node.js'],
          ...(params ? { parameters: params } : {}),
          transports: ['stdio'],
          auth: params?.[0]?.secret ? 'api-key' : 'none',
          recommended: true,
        };
      } else if (instType === '3') {
        installation = {
          name: 'UVX',
          config: JSON.stringify({ command: 'uvx', args: [pkg], ...(envObj ? { env: envObj } : {}) }, null, 2),
          prerequisites: ['Python', 'uv'],
          ...(params ? { parameters: params } : {}),
          transports: ['stdio'],
          auth: params?.[0]?.secret ? 'api-key' : 'none',
          recommended: true,
        };
      } else {
        const dockerArgs = ['run', '-i', '--rm', ...(envKey ? ['-e', envKey] : []), pkg];
        installation = {
          name: 'Docker',
          config: JSON.stringify({ command: 'docker', args: dockerArgs, ...(envObj ? { env: envObj } : {}) }, null, 2),
          prerequisites: ['Docker'],
          ...(params ? { parameters: params } : {}),
          transports: ['stdio'],
          auth: params?.[0]?.secret ? 'api-key' : 'none',
          recommended: true,
        };
      }
    }

    const entry = ServerSchema.parse({
      id,
      name,
      description,
      author,
      url,
      ...(homepage ? { homepage } : {}),
      category,
      tags,
      installations: [installation],
      official: false,
      verified: false,
      featured: false,
    });

    const outPath = path.join('servers', `${entry.id}.yaml`);
    await fs.writeFile(outPath, yaml.dump(entry, { lineWidth: 100, noRefs: true }));
    console.log(`\n✅ Created ${outPath}! Run "npm run all" to verify.`);
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('💥 Error:', err.message);
  process.exit(1);
});
