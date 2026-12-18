# MCP Registry

[![Deploy Registry](https://github.com/ravitemer/mcp-registry/actions/workflows/deploy.yml/badge.svg)](https://github.com/ravitemer/mcp-registry/actions/workflows/deploy.yml)
[![Validate Pull Request](https://github.com/ravitemer/mcp-registry/actions/workflows/validate-pr.yml/badge.svg)](https://github.com/ravitemer/mcp-registry/actions/workflows/validate-pr.yml)
[![GitHub Sponsors](https://img.shields.io/github/sponsors/ravitemer?label=Sponsor&logo=github)](https://github.com/sponsors/ravitemer)

A **curated, verified, multi-client Model Context Protocol (MCP) server registry** — synced with the [Official MCP Registry](https://registry.modelcontextprotocol.io) and powering the marketplace inside [**mcphub.nvim**](https://github.com/ravitemer/mcphub.nvim).

<!-- corporate-feature:start -->
<!-- corporate-feature:end -->

- **Browse Interactive Catalog:** [ravitemer.github.io/mcp-registry](https://ravitemer.github.io/mcp-registry/)
- **JSON Feed (mcphub.nvim & clients):** `https://ravitemer.github.io/mcp-registry/registry.json`
- **Minified JSON Feed:** `https://ravitemer.github.io/mcp-registry/registry.min.json`
- **Official Subregistry Feed (`v0.1`):** `https://ravitemer.github.io/mcp-registry/v0.1/servers.json`

---

## Why This Registry?

The raw MCP ecosystem now has tens of thousands of uncategorized servers, tunnels, and abandoned experiments. This registry focuses on **signal over noise**:

- **150+ Curated Servers Across 14 Categories** — including first-party official servers from GitHub, GitLab, Notion, Linear, Atlassian, Slack, Stripe, Supabase, Cloudflare, Vercel, Netlify, AWS Labs, Microsoft Azure, Google Firebase, Chrome DevTools, Playwright, Figma, Sentry, Datadog, Grafana, Neon, Prisma, MongoDB, Snowflake, ClickHouse, PostHog, Exa, Perplexity, Brave, Firecrawl, Zapier, and more.
- **Ready-to-Use Multi-Client Configs** — One-click copy or deeplink install for **mcphub.nvim**, **Claude Desktop**, **Cursor**, **VS Code**, **Gemini CLI**, **Claude Code**, and **Codex CLI**.
- **Modern MCP Spec Ready** — First-class support for Remote **Streamable HTTP** + **OAuth 2.1**, local `npx` / `uvx` / `docker` stdio packages, secret parameter tagging, and honest `archived` / `replacedBy` pointers.
- **Kept Fresh Automatically** — Linked to `registry.modelcontextprotocol.io/v0.1` for weekly version & metadata syncing, deploy-time GitHub stars & npm weekly download enrichment, and automated npm/PyPI/URL health checks.
- **Zero-Breakage Contract** — `registry.json` stays 100% backward-compatible with existing `mcphub.nvim` installations.

---

## Live Endpoints

| Endpoint | Description |
| :--- | :--- |
| `/registry.json` | Full curated catalog (`schemaVersion: 1.1.0`, backward-compatible with `mcphub.nvim`) |
| `/registry.min.json` | Minified version of `registry.json` for fast fetching |
| `/servers/<id>.json` | Individual server JSON document (e.g. `/servers/supabase.json`) |
| `/v0.1/servers.json` | Static subregistry export matching Official MCP Registry `2025-12-11` `server.schema.json` |

---

## Maintainer & Developer CLI

```bash
npm install

# Run unit tests, strict Zod schema + semantic validation, and build dist/
npm run all

# Create a new server interactively (supports pasting an Official MCP Registry name!)
npm run new-server

# Import directly from Official MCP Registry (registry.modelcontextprotocol.io/v0.1)
npm run import -- com.notion/mcp --id notion --category productivity --official --verified --write

# Sync version, icon, and homepage updates for all linked official servers
npm run sync            # dry-run preview
npm run sync -- --write # apply safe updates

# Verify npm/PyPI packages, GitHub URLs, and remote MCP endpoints
npm run check-health
npm run check-health -- --server supabase

# Live MCP protocol smoke test (remote Streamable HTTP or local stdio with --exec)
npm run smoke-test -- deepwiki
npm run smoke-test -- everything --exec

# Refresh GitHub stars & npm weekly downloads locally
npm run enrich
```

---

## Contributing

We welcome PRs for **official vendor MCP servers** and **high-quality open-source community servers**!
Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for our listing criteria, canonical category list, and 60-second submission workflow.

---

## Sponsors & Partnerships

This registry and [**mcphub.nvim**](https://github.com/ravitemer/mcphub.nvim) are built and maintained independently in open source.

- **Support development:** [Sponsor `@ravitemer` on GitHub Sponsors](https://github.com/sponsors/ravitemer)
- **For teams:** [Monthly sponsorships](https://ravitemer.github.io/mcphub.nvim/sponsor.html) fund registry maintenance. All servers follow the same listing and ranking criteria.
