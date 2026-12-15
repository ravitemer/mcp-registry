import { z } from 'zod';

/**
 * Canonical category taxonomy for the MCP Registry.
 * Shared across schema validation, build output, CLI tooling, and web UI.
 */
export const CATEGORIES = [
    {
        id: 'developer-tools',
        label: 'Developer Tools',
        description: 'Source control, issue tracking, code analysis, and dev workflows',
    },
    {
        id: 'databases',
        label: 'Databases',
        description: 'SQL, NoSQL, vector databases, ORMs, and database platforms',
    },
    {
        id: 'cloud-infrastructure',
        label: 'Cloud & Infrastructure',
        description: 'Cloud providers, hosting, containers, IaC, and edge platforms',
    },
    {
        id: 'productivity',
        label: 'Productivity',
        description: 'Notes, docs, project management, calendars, and workspaces',
    },
    {
        id: 'communication',
        label: 'Communication',
        description: 'Messaging, email, chat platforms, and customer support',
    },
    {
        id: 'browser-automation',
        label: 'Browser & Automation',
        description: 'Browser control, UI testing, and workflow automation',
    },
    {
        id: 'search-and-web',
        label: 'Search & Web',
        description: 'Web search, crawling, scraping, and content extraction',
    },
    {
        id: 'design-and-media',
        label: 'Design & Media',
        description: 'UI/UX design, 3D modeling, audio, video, and creative tools',
    },
    {
        id: 'ai-and-memory',
        label: 'AI & Memory',
        description: 'Knowledge graphs, reasoning, memory, and AI model platforms',
    },
    {
        id: 'finance-and-payments',
        label: 'Finance & Payments',
        description: 'Payments, commerce, accounting, and financial services',
    },
    {
        id: 'monitoring-and-security',
        label: 'Monitoring & Security',
        description: 'Error tracking, observability, security scanning, and DNS',
    },
    {
        id: 'data-and-analytics',
        label: 'Data & Analytics',
        description: 'Data warehouses, BI, product analytics, and pipelines',
    },
    {
        id: 'research-and-docs',
        label: 'Research & Docs',
        description: 'Technical documentation, scientific papers, and legal/signatures',
    },
    {
        id: 'other',
        label: 'Other',
        description: 'General utilities, voice agents, and specialized integrations',
    },
];

export const CATEGORY_IDS = /** @type {[string, ...string[]]} */ (
    CATEGORIES.map((c) => c.id)
);

/**
 * Mapping from legacy ad-hoc categories to canonical category IDs.
 */
export const LEGACY_CATEGORY_MAP = {
    '3d-modeling': 'design-and-media',
    'Messaging': 'communication',
    'messaging': 'communication',
    'browser-automation': 'browser-automation',
    'browser-control': 'browser-automation',
    'code-interpreter': 'developer-tools',
    'communication': 'communication',
    'database': 'databases',
    'database-management': 'databases',
    'datetime': 'other',
    'design': 'design-and-media',
    'development': 'developer-tools',
    'digital-signatures': 'research-and-docs',
    'documentation': 'research-and-docs',
    'knowledge-graph': 'ai-and-memory',
    'knowledge-retrieval': 'ai-and-memory',
    'payments': 'finance-and-payments',
    'project-management': 'productivity',
    'research': 'research-and-docs',
    'security': 'monitoring-and-security',
    'source-control': 'developer-tools',
    'ui-generation': 'design-and-media',
    'version-control': 'developer-tools',
    'voice-agents': 'other',
    'web-scraping': 'search-and-web',
    'web-search': 'search-and-web',
};

export const TRANSPORTS = ['stdio', 'sse', 'streamable-http'];
export const AUTH_TYPES = ['none', 'api-key', 'oauth', 'custom-header'];
export const SERVER_STATUSES = ['active', 'deprecated', 'archived'];
export const PLATFORMS = ['macos', 'linux', 'windows'];
export const CAPABILITIES = ['tools', 'resources', 'prompts', 'sampling', 'tasks'];

/**
 * Schema for configuration parameters.
 * Defines placeholders (${KEY}) used in installation configuration templates.
 */
export const ParameterSchema = z.object({
    name: z.string().min(1).describe('Human-readable name for the parameter'),
    key: z
        .string()
        .min(1)
        .regex(/^[A-Z0-9_]+$/, 'Key must be UPPER_CASE with underscores')
        .describe('The placeholder key used in configuration templates'),
    description: z.string().optional().describe('Detailed description of the parameter'),
    placeholder: z.string().optional().describe('Example value shown to the user'),
    required: z.boolean().default(true).describe('Whether this parameter is required'),
    secret: z.boolean().optional().describe('Whether this value is sensitive (API key, token, password)'),
    default: z.string().optional().describe('Default value if omitted'),
    choices: z.array(z.string().min(1)).optional().describe('Allowed preset values'),
}).strict();

/**
 * Schema for different installation methods.
 * Keeps `config` as a valid JSON string for 100% compatibility with mcphub.nvim.
 */
export const InstallationSchema = z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    config: z
        .string()
        .min(1)
        .refine(
            (val) => {
                try {
                    const parsed = JSON.parse(val);
                    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
                } catch {
                    return false;
                }
            },
            { message: 'config must be a valid JSON object' }
        ),
    prerequisites: z.array(z.string()).optional(),
    parameters: z.array(ParameterSchema).optional(),
    transports: z.array(z.enum(['stdio', 'sse', 'streamable-http'])).optional(),
    auth: z.enum(['none', 'api-key', 'oauth', 'custom-header']).optional(),
    recommended: z.boolean().optional(),
    platforms: z.array(z.enum(['macos', 'linux', 'windows'])).optional(),
}).strict().superRefine((inst, ctx) => {
    const paramKeys = (inst.parameters || []).map((p) => p.key);

    // Check duplicate parameter keys within an installation
    const seen = new Set();
    for (const key of paramKeys) {
        if (seen.has(key)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: `Duplicate parameter key: ${key}`,
                path: ['parameters'],
            });
        }
        seen.add(key);
    }

    // Extract all ${VAR} from config and ensure exact 1:1 match with parameters
    const matches = Array.from(inst.config.matchAll(/\$\{([A-Z0-9_]+)\}/g)).map((m) => m[1]);
    const uniqueMatches = new Set(matches);

    const missingInParams = [...uniqueMatches].filter((k) => !seen.has(k));
    const unusedParams = paramKeys.filter((k) => !uniqueMatches.has(k));

    if (missingInParams.length > 0 || unusedParams.length > 0) {
        const details = [];
        if (missingInParams.length > 0) details.push(`missing parameter definitions: ${missingInParams.join(', ')}`);
        if (unusedParams.length > 0) details.push(`unused parameters: ${unusedParams.join(', ')}`);
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `All \${VAR} in config must match parameters (${details.join('; ')})`,
            path: ['config'],
        });
    }
});

/**
 * Main schema for MCP server registry entries.
 * Backward-compatible with mcphub.nvim (all new fields are additive).
 */
export const ServerSchema = z.object({
    // Basic information
    id: z
        .string()
        .min(3)
        .regex(/^[a-zA-Z0-9_]{3,}$/, 'ID must be alphanumeric with underscores only, minimum 3 characters')
        .describe('Unique identifier for the server (alphanumeric and underscores only)'),
    name: z.string().min(1).describe('Human-readable display name'),
    description: z.string().min(1).max(400).describe('Brief description (under 400 chars)'),

    // Author and source
    author: z.string().min(1).describe('Author or organization name'),
    url: z.string().url().describe('URL to the GitHub repository or main documentation'),
    homepage: z.string().url().optional().describe('Official product/docs homepage when separate from GitHub URL'),
    icon: z.string().url().optional().describe('Square icon/logo URL'),
    license: z.string().optional().describe("Software license (e.g., 'MIT', 'Apache-2.0')"),
    version: z.string().optional().describe('Latest known server version'),

    // Upstream official registry linkage
    officialRegistryName: z
        .string()
        .regex(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/, 'Must be reverse-DNS format like com.vendor/server')
        .optional()
        .describe('Identifier in the Official MCP Registry (registry.modelcontextprotocol.io)'),

    // Classification
    category: z.enum(CATEGORY_IDS).describe('Canonical primary category'),
    tags: z.array(z.string().min(1)).min(1).describe('Searchable keywords and tags'),
    capabilities: z.array(z.enum(['tools', 'resources', 'prompts', 'sampling', 'tasks'])).optional(),

    // Installation options
    installations: z.array(InstallationSchema).min(1).describe('Available installation methods'),

    // Lifecycle and quality indicators
    status: z.enum(['active', 'deprecated', 'archived']).default('active'),
    deprecationNotice: z.string().max(300).optional(),
    replacedBy: z
        .string()
        .regex(/^[a-zA-Z0-9_]{3,}$/)
        .optional()
        .describe('Server ID that replaces this deprecated/archived server'),
    official: z.boolean().default(false).describe('True for first-party vendor or official MCP reference servers'),
    featured: z.boolean().default(false).describe('Whether this server is featured/recommended'),
    verified: z.boolean().default(false).describe('Whether verified by maintainers'),
    sponsored: z.boolean().default(false).describe('Transparent indicator for sponsored placement'),
}).strict().superRefine((server, ctx) => {
    if (server.replacedBy && server.status === 'active') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'replacedBy should only be set when status is deprecated or archived',
            path: ['replacedBy'],
        });
    }
    if (server.status !== 'active' && server.featured) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Deprecated or archived servers cannot be marked featured',
            path: ['featured'],
        });
    }
});

export const SCHEMA_VERSION = '1.1.0';
export const REGISTRY_VERSION = '1.0.0';
