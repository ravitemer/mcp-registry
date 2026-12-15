import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { ServerSchema } from '../schemas/server-entry.js';

const DEFAULT_SERVERS_DIR = 'servers';

/**
 * Validate semantic rules for a single installation's parsed JSON config.
 */
function validateInstallationConfig(inst, file) {
  const issues = [];
  let cfg;
  try {
    cfg = JSON.parse(inst.config);
  } catch {
    return [`${file} (${inst.name}): config is not valid JSON`];
  }

  const hasCommand = typeof cfg.command === 'string' && cfg.command.trim().length > 0;
  const hasUrl = typeof cfg.url === 'string' && cfg.url.trim().length > 0;

  if (!hasCommand && !hasUrl) {
    issues.push(`${file} (${inst.name}): config must include either "command" (local stdio) or "url" (remote)`);
  }
  if (hasUrl && !/^https?:\/\//i.test(cfg.url) && !cfg.url.includes('${')) {
    issues.push(`${file} (${inst.name}): remote "url" must start with http:// or https://`);
  }
  if (cfg.args !== undefined && !Array.isArray(cfg.args)) {
    issues.push(`${file} (${inst.name}): "args" must be an array`);
  }
  if (cfg.env !== undefined && (typeof cfg.env !== 'object' || cfg.env === null || Array.isArray(cfg.env))) {
    issues.push(`${file} (${inst.name}): "env" must be an object`);
  }
  if (cfg.headers !== undefined && (typeof cfg.headers !== 'object' || cfg.headers === null || Array.isArray(cfg.headers))) {
    issues.push(`${file} (${inst.name}): "headers" must be an object`);
  }

  return issues;
}

/**
 * Validate all server YAML definitions in a directory.
 * @param {{ serversDir?: string, silent?: boolean }} options
 */
export async function validateRegistry(options = {}) {
  const serversDir = options.serversDir || DEFAULT_SERVERS_DIR;
  const silent = Boolean(options.silent);
  const log = silent ? () => {} : console.log;
  const logErr = silent ? () => {} : console.error;

  log('🔍 Validating MCP Registry servers...');

  const serverFiles = (await fs.readdir(serversDir)).sort();
  const servers = [];
  const errors = [];
  const warnings = [];

  const ids = new Map();
  const names = new Map();
  const officialNames = new Map();

  for (const file of serverFiles) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) {
      continue;
    }

    const filePath = path.join(serversDir, file);
    const content = await fs.readFile(filePath, 'utf-8');

    try {
      const data = yaml.load(content);
      const parsed = ServerSchema.parse(data);

      // Unique ID check
      if (ids.has(parsed.id)) {
        errors.push(`Duplicate id "${parsed.id}" in ${file} and ${ids.get(parsed.id)}`);
      } else {
        ids.set(parsed.id, file);
      }

      // Unique Name check (case-insensitive)
      const normalizedName = parsed.name.trim().toLowerCase();
      if (names.has(normalizedName)) {
        errors.push(`Duplicate name "${parsed.name}" in ${file} and ${names.get(normalizedName)}`);
      } else {
        names.set(normalizedName, file);
      }

      // Unique Official Registry Name check
      if (parsed.officialRegistryName) {
        const regKey = parsed.officialRegistryName.toLowerCase();
        if (officialNames.has(regKey)) {
          errors.push(
            `Duplicate officialRegistryName "${parsed.officialRegistryName}" in ${file} and ${officialNames.get(regKey)}`
          );
        } else {
          officialNames.set(regKey, file);
        }
      }

      // Unique installation names & config structure checks
      const instNames = new Set();
      for (const inst of parsed.installations) {
        const key = inst.name.trim().toLowerCase();
        if (instNames.has(key)) {
          errors.push(`Duplicate installation name "${inst.name}" in ${file}`);
        }
        instNames.add(key);

        const cfgIssues = validateInstallationConfig(inst, file);
        errors.push(...cfgIssues);
      }

      // Filename convention warning (non-fatal for existing files)
      const expectedStem = parsed.id;
      const actualStem = file.replace(/\.ya?ml$/, '');
      if (actualStem !== expectedStem && actualStem.replace(/-/g, '_') !== expectedStem) {
        warnings.push(`${file}: filename stem "${actualStem}" differs from id "${expectedStem}"`);
      }

      servers.push({ file, data: parsed });
    } catch (error) {
      if (error.errors) {
        for (const err of error.errors) {
          errors.push(`${file} -> ${err.path.join('.') || '(root)'}: ${err.message}`);
        }
      } else {
        errors.push(`${file}: ${error.message}`);
      }
    }
  }

  // Cross-server checks (e.g., replacedBy must point to a real server ID)
  for (const { file, data } of servers) {
    if (data.replacedBy && !ids.has(data.replacedBy)) {
      errors.push(`${file}: replacedBy "${data.replacedBy}" does not match any server id in the registry`);
    }
  }

  if (warnings.length > 0) {
    log(`\n⚠️  Warnings (${warnings.length}):`);
    for (const w of warnings) log(`   - ${w}`);
  }

  if (errors.length > 0) {
    logErr(`\n❌ Validation failed with ${errors.length} error(s):`);
    for (const e of errors) logErr(`   - ${e}`);
    return { valid: false, servers, errors, warnings };
  }

  log(`\n🎉 All ${servers.length} servers are valid!`);
  return { valid: true, servers, errors, warnings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await validateRegistry();
  if (!result.valid) {
    process.exit(1);
  }
}
