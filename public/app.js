const state = {
  registry: null,
  servers: [],
  categories: [],
  query: '',
  category: 'all',
  filter: 'active', // active | official | remote | oauth | local | featured | all
  sort: 'featured',
  activeServer: null,
  activeInstallIdx: 0,
  activeClient: 'mcphub',
  paramValues: {},
};

const CLIENTS = [
  { id: 'mcphub', label: 'mcphub.nvim', file: '~/.config/mcphub/servers.json' },
  { id: 'claude_desktop', label: 'Claude Desktop', file: 'claude_desktop_config.json' },
  { id: 'cursor', label: 'Cursor', file: '.cursor/mcp.json' },
  { id: 'vscode', label: 'VS Code', file: '.vscode/mcp.json' },
  { id: 'gemini_cli', label: 'Gemini CLI', file: '~/.gemini/settings.json' },
  { id: 'claude_code', label: 'Claude Code', file: 'Terminal command' },
  { id: 'codex_cli', label: 'Codex CLI', file: '~/.codex/config.toml' },
];

const QUICK_FILTERS = [
  { id: 'active', label: 'All Active' },
  { id: 'official', label: 'Official' },
  { id: 'remote', label: 'Remote / Zero-Install' },
  { id: 'oauth', label: 'OAuth' },
  { id: 'local', label: 'Local (NPX / UVX / Docker)' },
  { id: 'featured', label: 'Featured' },
  { id: 'all', label: 'Include Archived' },
];

const $ = (sel) => document.querySelector(sel);

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatNumber(n) {
  if (!n || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function getInitials(name) {
  return String(name || '?')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

function hasRemoteInstall(server) {
  return (server.installations || []).some((i) =>
    (i.transports || []).some((t) => t === 'streamable-http' || t === 'sse')
  );
}

function hasOAuthInstall(server) {
  return (server.installations || []).some((i) => i.auth === 'oauth');
}

function hasLocalInstall(server) {
  return (server.installations || []).some((i) => (i.transports || []).includes('stdio'));
}

/* ---------- Theme Toggle (Modern Web Guidance two-state pattern) ---------- */
function initThemeToggle() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const btn = $('#theme-toggle');
  if (!meta || !btn) return;

  const getSystemScheme = () =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

  const getRenderedScheme = () => {
    const val = meta.content;
    if (val === 'dark' || val === 'light') return val;
    return getSystemScheme();
  };

  btn.addEventListener('click', () => {
    const target = getRenderedScheme() === 'dark' ? 'light' : 'dark';
    const system = getSystemScheme();
    if (target === system) {
      try {
        localStorage.removeItem('color-scheme');
      } catch {
        // Ignore storage restrictions
      }
      meta.content = 'light dark';
    } else {
      try {
        localStorage.setItem('color-scheme', target);
      } catch {
        // Ignore storage restrictions
      }
      meta.content = target;
    }
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'color-scheme') {
      meta.content = e.newValue || 'light dark';
    }
  });
}

/* ---------- Safari fallback for <dialog closedby="any"> ---------- */
function initDialogLightDismissFallback(dialog) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const isOutside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && isOutside(e)) dialog.close();
  });
}

/* ---------- Client Config Generators ---------- */
function substituteParams(configStr, values) {
  return configStr.replace(/\$\{([A-Z0-9_]+)\}/g, (full, key) => {
    const v = values[key];
    return v && v.trim() !== '' ? v.trim() : full;
  });
}

function buildClientSnippet(server, installation, clientId, paramValues) {
  const raw = substituteParams(installation.config, paramValues);
  const cfg = JSON.parse(raw);
  const id = server.id;
  const isRemote = Boolean(cfg.url);

  switch (clientId) {
    case 'mcphub':
      return JSON.stringify({ mcpServers: { [id]: cfg } }, null, 2);

    case 'claude_desktop': {
      if (isRemote) {
        const remoteArgs = ['-y', 'mcp-remote', cfg.url];
        if (cfg.headers) {
          for (const [k, v] of Object.entries(cfg.headers)) {
            remoteArgs.push('--header', `${k}: ${v}`);
          }
        }
        return JSON.stringify(
          {
            mcpServers: {
              [id]: {
                command: 'npx',
                args: remoteArgs,
              },
            },
          },
          null,
          2
        );
      }
      return JSON.stringify({ mcpServers: { [id]: cfg } }, null, 2);
    }

    case 'cursor':
      return JSON.stringify({ mcpServers: { [id]: cfg } }, null, 2);

    case 'vscode': {
      const vsCfg = isRemote
        ? { type: (installation.transports || []).includes('sse') && !(installation.transports || []).includes('streamable-http') ? 'sse' : 'http', url: cfg.url, ...(cfg.headers ? { headers: cfg.headers } : {}) }
        : { type: 'stdio', command: cfg.command, ...(cfg.args ? { args: cfg.args } : {}), ...(cfg.env ? { env: cfg.env } : {}) };
      return JSON.stringify({ servers: { [id]: vsCfg } }, null, 2);
    }

    case 'gemini_cli': {
      const gCfg = isRemote
        ? { httpUrl: cfg.url, ...(cfg.headers ? { headers: cfg.headers } : {}) }
        : cfg;
      return JSON.stringify({ mcpServers: { [id]: gCfg } }, null, 2);
    }

    case 'claude_code': {
      if (isRemote) {
        const transport = (installation.transports || []).includes('sse') && !(installation.transports || []).includes('streamable-http') ? 'sse' : 'http';
        const headerFlags = cfg.headers
          ? Object.entries(cfg.headers)
              .map(([k, v]) => `--header "${k}: ${v}"`)
              .join(' ')
          : '';
        return `claude mcp add --transport ${transport} ${id} ${cfg.url}${headerFlags ? ' ' + headerFlags : ''}`;
      }
      const envFlags = cfg.env
        ? Object.entries(cfg.env)
            .map(([k, v]) => `-e ${k}="${v}"`)
            .join(' ')
        : '';
      const cmdPart = [cfg.command, ...(cfg.args || [])].join(' ');
      return `claude mcp add ${id}${envFlags ? ' ' + envFlags : ''} -- ${cmdPart}`;
    }

    case 'codex_cli': {
      const lines = [`[mcp_servers.${id}]`];
      if (isRemote) {
        lines.push(`url = ${JSON.stringify(cfg.url)}`);
        if (cfg.headers && Object.keys(cfg.headers).length > 0) {
          lines.push('');
          lines.push(`[mcp_servers.${id}.http_headers]`);
          for (const [k, v] of Object.entries(cfg.headers)) {
            lines.push(`${JSON.stringify(k)} = ${JSON.stringify(v)}`);
          }
        }
      } else {
        lines.push(`command = ${JSON.stringify(cfg.command)}`);
        if (cfg.args) {
          lines.push(`args = [${cfg.args.map((a) => JSON.stringify(a)).join(', ')}]`);
        }
        if (cfg.env && Object.keys(cfg.env).length > 0) {
          lines.push('');
          lines.push(`[mcp_servers.${id}.env]`);
          for (const [k, v] of Object.entries(cfg.env)) {
            lines.push(`${k} = ${JSON.stringify(v)}`);
          }
        }
      }
      return lines.join('\n');
    }

    default:
      return JSON.stringify({ mcpServers: { [id]: cfg } }, null, 2);
  }
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function buildDeeplinks(server, installation, paramValues) {
  const raw = substituteParams(installation.config, paramValues);
  const cfg = JSON.parse(raw);
  const isRemote = Boolean(cfg.url);

  // Cursor deeplink: cursor://anysphere.cursor-deeplink/mcp/install?name=<id>&config=<base64>
  const cursorBase64 = toBase64Utf8(JSON.stringify(cfg));
  const cursorUrl = `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(server.id)}&config=${encodeURIComponent(cursorBase64)}`;

  // VS Code deeplink: vscode:mcp/install?<urlEncodedJson>
  const vsPayload = isRemote
    ? { name: server.id, type: 'http', url: cfg.url, ...(cfg.headers ? { headers: cfg.headers } : {}) }
    : { name: server.id, type: 'stdio', command: cfg.command, ...(cfg.args ? { args: cfg.args } : {}), ...(cfg.env ? { env: cfg.env } : {}) };
  const vscodeUrl = `vscode:mcp/install?${encodeURIComponent(JSON.stringify(vsPayload))}`;

  return { cursorUrl, vscodeUrl };
}

/* ---------- URL State Sync ---------- */
function readUrlParams() {
  const params = new URLSearchParams(window.location.search);
  state.query = params.get('q') || '';
  state.category = params.get('category') || 'all';
  state.filter = params.get('filter') || 'active';
  state.sort = params.get('sort') || 'featured';
  return params.get('server');
}

function writeUrlParams() {
  const params = new URLSearchParams();
  if (state.query) params.set('q', state.query);
  if (state.category !== 'all') params.set('category', state.category);
  if (state.filter !== 'active') params.set('filter', state.filter);
  if (state.sort !== 'featured') params.set('sort', state.sort);
  if (state.activeServer) params.set('server', state.activeServer.id);
  const qs = params.toString();
  const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, '', nextUrl);
}

/* ---------- Filtering & Rendering ---------- */
function getFilteredServers() {
  const q = state.query.trim().toLowerCase();

  let list = state.servers.filter((s) => {
    const isArchived = s.status === 'archived' || s.status === 'deprecated';
    if (state.filter !== 'all' && isArchived) return false;
    if (state.filter === 'official' && !s.official) return false;
    if (state.filter === 'remote' && !hasRemoteInstall(s)) return false;
    if (state.filter === 'oauth' && !hasOAuthInstall(s)) return false;
    if (state.filter === 'local' && !hasLocalInstall(s)) return false;
    if (state.filter === 'featured' && !s.featured) return false;

    if (state.category !== 'all' && s.category !== state.category) return false;

    if (q) {
      const hay = `${s.name} ${s.id} ${s.description} ${s.author} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list = [...list].sort((a, b) => {
    switch (state.sort) {
      case 'stars':
        return (b.stars || 0) - (a.stars || 0) || a.name.localeCompare(b.name);
      case 'downloads':
        return (b.npmDownloads || 0) - (a.npmDownloads || 0) || (b.stars || 0) - (a.stars || 0);
      case 'updated':
        return (b.lastCommit || 0) - (a.lastCommit || 0) || a.name.localeCompare(b.name);
      case 'name':
        return a.name.localeCompare(b.name);
      case 'featured':
      default: {
        const score = (s) =>
          (s.status === 'active' ? 1000 : 0) +
          (s.featured ? 100 : 0) +
          (s.official ? 40 : 0) +
          (hasRemoteInstall(s) ? 10 : 0);
        return score(b) - score(a) || (b.stars || 0) - (a.stars || 0) || a.name.localeCompare(b.name);
      }
    }
  });

  return list;
}

function renderQuickFilters() {
  const container = $('#quick-filters');
  container.innerHTML = QUICK_FILTERS.map(
    (f) => `<button type="button" class="chip" data-filter="${f.id}" aria-pressed="${state.filter === f.id}">${escapeHtml(f.label)}</button>`
  ).join('');
}

function renderCategoryPills() {
  const container = $('#category-pills');
  const activeCount = state.servers.filter((s) => s.status === 'active').length;
  const pills = [
    `<button type="button" class="chip" data-category="all" aria-pressed="${state.category === 'all'}">All <span class="chip-count">${activeCount}</span></button>`,
    ...state.categories
      .filter((c) => c.count > 0)
      .map(
        (c) =>
          `<button type="button" class="chip" data-category="${escapeHtml(c.id)}" aria-pressed="${state.category === c.id}">${escapeHtml(c.label)} <span class="chip-count">${c.count}</span></button>`
      ),
  ];
  container.innerHTML = pills.join('');
}

function formatVersion(v) {
  if (!v) return '';
  return `v${String(v).replace(/^v/i, '')}`;
}

function renderIconHtml(server) {
  const initials = escapeHtml(getInitials(server.name));
  if (server.icon) {
    return `<img class="server-icon" src="${escapeHtml(server.icon)}" alt="" loading="lazy" decoding="async" data-fallback-initials="${initials}">`;
  }
  return `<span class="server-icon-fallback" aria-hidden="true">${initials}</span>`;
}

function renderGrid() {
  const list = getFilteredServers();
  const grid = $('#servers-grid');
  const summary = $('#results-summary');

  summary.textContent = `Showing ${list.length} of ${state.servers.length} servers`;

  if (list.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <p><strong>No MCP servers matched your filters.</strong></p>
        <p>Try clearing your search or switching back to "All Active".</p>
        <button type="button" class="btn-secondary" id="reset-filters-btn">Reset filters</button>
      </div>
    `;
    const resetBtn = $('#reset-filters-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        state.query = '';
        state.category = 'all';
        state.filter = 'active';
        $('#search-input').value = '';
        renderQuickFilters();
        renderCategoryPills();
        renderGrid();
        writeUrlParams();
      });
    }
    return;
  }

  const catLabels = Object.fromEntries(state.categories.map((c) => [c.id, c.label]));

  grid.innerHTML = list
    .map((s) => {
      const badges = [];
      if (s.status === 'archived' || s.status === 'deprecated') {
        badges.push(`<span class="badge badge-archived">Archived</span>`);
      }
      if (s.official) badges.push(`<span class="badge badge-official">Official</span>`);
      if (s.featured) badges.push(`<span class="badge badge-featured">Featured</span>`);
      if (hasRemoteInstall(s)) badges.push(`<span class="badge badge-remote">Remote</span>`);
      if (hasOAuthInstall(s)) badges.push(`<span class="badge badge-oauth">OAuth</span>`);

      const metrics = [];
      if (s.stars > 0) metrics.push(`<span title="GitHub stars">★ ${formatNumber(s.stars)}</span>`);
      if (s.npmDownloads > 0) metrics.push(`<span title="Weekly npm downloads">↓ ${formatNumber(s.npmDownloads)}/wk</span>`);
      metrics.push(`<span>${s.installations.length} ${s.installations.length === 1 ? 'method' : 'methods'}</span>`);

      return `
        <button type="button" class="server-card ${s.status !== 'active' ? 'is-archived' : ''}" data-server-id="${escapeHtml(s.id)}">
          <div class="card-head">
            ${renderIconHtml(s)}
            <div class="card-title-wrap">
              <h2 class="card-title">${escapeHtml(s.name)}</h2>
              <div class="card-author">by ${escapeHtml(s.author)}${s.version ? ` · ${escapeHtml(formatVersion(s.version))}` : ''}</div>
            </div>
          </div>
          <p class="card-desc">${escapeHtml(s.description)}</p>
          <div class="badges-row">${badges.join('')}</div>
          <div class="card-footer">
            <span>${escapeHtml(catLabels[s.category] || s.category)}</span>
            <div class="card-metrics">${metrics.join('')}</div>
          </div>
        </button>
      `;
    })
    .join('');
}

/* ---------- Modal Dialog ---------- */
function renderDialogContent() {
  const s = state.activeServer;
  if (!s) return;

  const inst = s.installations[state.activeInstallIdx] || s.installations[0];
  const client = CLIENTS.find((c) => c.id === state.activeClient) || CLIENTS[0];
  const snippet = buildClientSnippet(s, inst, client.id, state.paramValues);
  const { cursorUrl, vscodeUrl } = buildDeeplinks(s, inst, state.paramValues);

  $('#dialog-icon').innerHTML = renderIconHtml(s);
  $('#dialog-title').textContent = s.name;
  $('#dialog-subtitle').textContent = `by ${s.author}${s.version ? ` · ${formatVersion(s.version)}` : ''}${s.license ? ` · ${s.license}` : ''}`;

  const archivedHtml =
    s.status !== 'active'
      ? `
      <div class="alert-archived">
        <span><strong>${s.status.toUpperCase()}:</strong> ${escapeHtml(s.deprecationNotice || 'This server is no longer actively maintained.')}</span>
        ${s.replacedBy ? `<button type="button" class="btn-secondary" id="jump-replacement-btn" data-replace="${escapeHtml(s.replacedBy)}">View replacement →</button>` : ''}
      </div>`
      : '';

  const badges = [];
  if (s.official) badges.push('<span class="badge badge-official">Official First-Party</span>');
  if (s.verified) badges.push('<span class="badge">Verified</span>');
  if (s.featured) badges.push('<span class="badge badge-featured">Featured</span>');
  if (inst.auth) badges.push(`<span class="badge badge-oauth">Auth: ${escapeHtml(inst.auth)}</span>`);
  for (const t of inst.transports || []) {
    badges.push(`<span class="badge badge-remote">${escapeHtml(t)}</span>`);
  }

  const links = [
    `<a class="btn-secondary" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">Source / Docs ↗</a>`,
  ];
  if (s.homepage && s.homepage !== s.url) {
    links.push(`<a class="btn-secondary" href="${escapeHtml(s.homepage)}" target="_blank" rel="noopener noreferrer">Homepage ↗</a>`);
  }
  if (s.officialRegistryName) {
    links.push(
      `<a class="btn-secondary" href="https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(s.officialRegistryName)}/versions/latest" target="_blank" rel="noopener noreferrer">Official Registry JSON ↗</a>`
    );
  }

  const installTabs = s.installations
    .map(
      (item, idx) =>
        `<button type="button" class="tab-btn" role="tab" data-install-idx="${idx}" aria-selected="${idx === state.activeInstallIdx}">${escapeHtml(item.name)}${item.recommended ? ' ★' : ''}</button>`
    )
    .join('');

  const clientTabs = CLIENTS.map(
    (c) =>
      `<button type="button" class="tab-btn" role="tab" data-client-id="${c.id}" aria-selected="${c.id === state.activeClient}">${escapeHtml(c.label)}</button>`
  ).join('');

  const paramsHtml =
    inst.parameters && inst.parameters.length > 0
      ? `
      <div>
        <div class="section-label">Parameters (optional preview fill-in)</div>
        <div class="params-grid">
          ${inst.parameters
            .map((p) => {
              const val = state.paramValues[p.key] || '';
              return `
                <div class="param-field">
                  <label for="param-${escapeHtml(p.key)}">
                    <span>${escapeHtml(p.name)}${p.required ? ' *' : ''}</span>
                    <span class="param-key">\${${escapeHtml(p.key)}}</span>
                  </label>
                  <input
                    id="param-${escapeHtml(p.key)}"
                    type="${p.secret ? 'password' : 'text'}"
                    data-param-key="${escapeHtml(p.key)}"
                    value="${escapeHtml(val)}"
                    placeholder="${escapeHtml(p.placeholder || `Enter ${p.key}`)}"
                    autocomplete="off"
                  />
                  ${p.description ? `<span class="param-help">${escapeHtml(p.description)}</span>` : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      </div>`
      : '';

  const prereqsHtml =
    inst.prerequisites && inst.prerequisites.length > 0
      ? `<div style="font-size:0.84rem;color:var(--text-muted)"><strong>Prerequisites:</strong> ${escapeHtml(inst.prerequisites.join(', '))}</div>`
      : '';

  $('#dialog-body').innerHTML = `
    ${archivedHtml}
    <p style="margin:0;color:var(--text-muted)">${escapeHtml(s.description)}</p>
    <div class="badges-row">${badges.join('')}</div>
    <div class="meta-links">${links.join('')}</div>

    <div>
      <div class="section-label">1. Choose Installation Method</div>
      <div class="tab-strip" role="tablist">${installTabs}</div>
      ${inst.description ? `<p style="margin:8px 0 0;font-size:0.85rem;color:var(--text-muted)">${escapeHtml(inst.description)}</p>` : ''}
    </div>

    ${prereqsHtml}
    ${paramsHtml}

    <div>
      <div class="section-label">2. Copy Config or One-Click Install</div>
      <div class="tab-strip" role="tablist" style="margin-bottom:10px">${clientTabs}</div>
      <div class="deeplink-row" style="margin-bottom:10px">
        <a class="btn-primary" id="cursor-deeplink" href="${escapeHtml(cursorUrl)}">Add to Cursor ↗</a>
        <a class="btn-secondary" id="vscode-deeplink" href="${escapeHtml(vscodeUrl)}">Install in VS Code ↗</a>
      </div>
      <div class="code-panel">
        <div class="code-panel-bar">
          <span>${escapeHtml(client.label)} · ${escapeHtml(client.file)}</span>
          <button type="button" class="copy-btn" id="copy-config-btn">Copy</button>
        </div>
        <pre><code id="config-code">${escapeHtml(snippet)}</code></pre>
      </div>
    </div>

    <div class="badges-row">
      ${(s.tags || []).map((t) => `<span class="badge">#${escapeHtml(t)}</span>`).join('')}
    </div>
  `;

  // Wire dynamic modal events
  const jumpBtn = $('#jump-replacement-btn');
  if (jumpBtn) {
    jumpBtn.addEventListener('click', () => openServerModal(jumpBtn.dataset.replace));
  }

  $('#dialog-body').querySelectorAll('[data-install-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeInstallIdx = Number(btn.dataset.installIdx);
      state.paramValues = {};
      renderDialogContent();
    });
  });

  $('#dialog-body').querySelectorAll('[data-client-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeClient = btn.dataset.clientId;
      renderDialogContent();
    });
  });

  $('#dialog-body').querySelectorAll('[data-param-key]').forEach((input) => {
    input.addEventListener('input', () => {
      state.paramValues[input.dataset.paramKey] = input.value;
      const updated = buildClientSnippet(s, inst, client.id, state.paramValues);
      $('#config-code').textContent = updated;
      const links = buildDeeplinks(s, inst, state.paramValues);
      const cursorEl = $('#cursor-deeplink');
      const vscodeEl = $('#vscode-deeplink');
      if (cursorEl) cursorEl.href = links.cursorUrl;
      if (vscodeEl) vscodeEl.href = links.vscodeUrl;
    });
  });

  $('#copy-config-btn').addEventListener('click', async () => {
    const code = $('#config-code').textContent;
    const btn = $('#copy-config-btn');
    try {
      await navigator.clipboard.writeText(code);
      btn.textContent = 'Copied ✓';
      setTimeout(() => (btn.textContent = 'Copy'), 1800);
    } catch {
      btn.textContent = 'Copy failed';
      setTimeout(() => (btn.textContent = 'Copy'), 1800);
    }
  });
}

function openServerModal(serverId) {
  const found = state.servers.find((s) => s.id === serverId);
  if (!found) return;
  state.activeServer = found;
  const recIdx = found.installations.findIndex((i) => i.recommended);
  state.activeInstallIdx = recIdx >= 0 ? recIdx : 0;
  state.paramValues = {};

  renderDialogContent();
  writeUrlParams();

  const dialog = $('#server-dialog');
  if (!dialog.open) dialog.showModal();
}

/* ---------- Bootstrap ---------- */
async function init() {
  initThemeToggle();
  const dialog = $('#server-dialog');
  initDialogLightDismissFallback(dialog);

  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    state.activeServer = null;
    writeUrlParams();
  });

  const initialServerId = readUrlParams();
  $('#search-input').value = state.query;
  $('#sort-select').value = state.sort;

  try {
    const res = await fetch('./registry.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.registry = data;
    state.servers = data.servers || [];
    state.categories = data.categories || [];

    const activeServers = state.servers.filter((s) => s.status === 'active');
    const officialCount = activeServers.filter((s) => s.official).length;
    const remoteCount = activeServers.filter((s) => hasRemoteInstall(s)).length;

    $('#stat-total').textContent = String(activeServers.length);
    $('#stat-official').textContent = String(officialCount);
    $('#stat-remote').textContent = String(remoteCount);
    $('#stat-categories').textContent = String(state.categories.filter((c) => c.count > 0).length);

    if (data.generatedAt) {
      const updated = new Date(data.generatedAt * 1000).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
      $('#footer-updated').textContent = `Updated ${updated} · Schema v${data.schemaVersion || data.version}`;
    }

    renderQuickFilters();
    renderCategoryPills();
    renderGrid();

    if (initialServerId) {
      openServerModal(initialServerId);
    }
  } catch (err) {
    $('#servers-grid').innerHTML = `
      <div class="empty-state">
        <p><strong>Could not load registry.json</strong></p>
        <p>${escapeHtml(err.message)}. Run <code>npm run build</code> and serve <code>dist/</code> to preview locally.</p>
      </div>
    `;
  }

  // Event listeners
  $('#search-input').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderGrid();
    writeUrlParams();
  });

  $('#sort-select').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderGrid();
    writeUrlParams();
  });

  $('#quick-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    renderQuickFilters();
    renderGrid();
    writeUrlParams();
  });

  $('#category-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-category]');
    if (!btn) return;
    state.category = btn.dataset.category;
    renderCategoryPills();
    renderGrid();
    writeUrlParams();
  });

  $('#servers-grid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-server-id]');
    if (!card) return;
    openServerModal(card.dataset.serverId);
  });

  // Graceful fallback for any server icon that fails to load (capture phase catches img error)
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (img instanceof HTMLImageElement && img.dataset.fallbackInitials) {
        const span = document.createElement('span');
        span.className = 'server-icon-fallback';
        span.setAttribute('aria-hidden', 'true');
        span.textContent = img.dataset.fallbackInitials;
        img.replaceWith(span);
      }
    },
    true
  );

  // Press "/" to focus search
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && !dialog.open) {
      e.preventDefault();
      $('#search-input').focus();
    }
  });
}

init();
