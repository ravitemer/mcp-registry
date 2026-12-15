# Contributing to MCP Registry

Thank you for helping grow a **high-signal, curated, trustworthy** Model Context Protocol (MCP) server registry for `mcphub.nvim`, Claude Desktop, Cursor, VS Code, Gemini CLI, Claude Code, and Codex CLI!

---

## Listing & Quality Policy

This registry is intentionally **curated** — we prioritize reliability and real developer/user value over raw server count. Before opening a PR, please check that your server meets these guidelines:

### What We Accept
1. **Established official vendor servers** — First-party hosted Streamable HTTP endpoints or official `npm` / `PyPI` / `OCI` packages from widely used developer platforms and software services (ideally also DNS-verified in the [Official MCP Registry](https://registry.modelcontextprotocol.io)).
2. **High-quality open-source community servers** that:
   - Publish actual open-source server code (not just a thin docs/client repo pointing to a closed-source paid backend) under a clear open-source license.
   - Install cleanly via a real published package (`npx`, `uvx`, `docker`, or Homebrew) or an open, free-to-use remote endpoint.
   - Show real community traction and active maintenance (as a general rule of thumb, **25+ GitHub stars** or clear demand from `mcphub.nvim` / MCP users).
   - Provide genuine, distinct functionality not already superseded by an official vendor server.

### What We Decline
- Brand-new or early-stage **closed-source / paid-credits SaaS** endpoints without established adoption — registering a domain on `registry.modelcontextprotocol.io` verifies ownership, not eligibility for this curated catalog.
- Promotional/SEO directories, backlink/ad-buying services, lead-gen/affiliate wrappers, thin proxies, or automated AI PR-submission campaigns.
- Duplicate wrappers of an existing official server unless they provide a meaningfully different capability (e.g., local self-hosted stdio mode when the vendor only offers cloud OAuth).
- Submissions with hardcoded secrets, broken packages, or fake/placeholder URLs.

> **Note on quality flags:** Leave `official`, `verified`, `featured`, and `sponsored` as `false` (or omit them) in your PR. Maintainers set these during review. If your company is interested in transparent **Featured / Sponsored** placement, see the Sponsorship section in `README.md`.

---

## Quick Start: Adding a Server in 60 Seconds

### Option A: Import from the Official MCP Registry (Fastest!)
If the server is already published on `registry.modelcontextprotocol.io`:

```bash
npm install
npm run import -- com.example/my-mcp --id my_mcp --category developer-tools --tags api,tools --write
```

### Option B: Interactive Generator
```bash
npm install
npm run new-server
```

Answer the prompts and the script will generate a schema-validated YAML file in `servers/<id>.yaml`.

### Option C: Write YAML Manually
Create `servers/<your_server_id>.yaml` matching `schemas/server-entry.js`.

**Canonical Categories** (you must pick one):
- `developer-tools`
- `databases`
- `cloud-infrastructure`
- `productivity`
- `communication`
- `browser-automation`
- `search-and-web`
- `design-and-media`
- `ai-and-memory`
- `finance-and-payments`
- `monitoring-and-security`
- `data-and-analytics`
- `research-and-docs`
- `other`

---

## Testing Before Opening a PR

Run all local checks before pushing:

```bash
# 1. Run unit tests, schema validation, and registry build
npm run all

# 2. Verify packages/URLs exist and are reachable
npm run check-health -- --server <your_server_id>

# 3. Optional: smoke-test a remote MCP endpoint or local zero-auth stdio server
npm run smoke-test -- <your_server_id>
npm run smoke-test -- <your_server_id> --exec
```

When you open a Pull Request, GitHub Actions will automatically validate your submission and post a **PR Review Scorecard** checking schema compliance, package availability, GitHub activity, and Official Registry linkage.
