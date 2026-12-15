## Server Submission Checklist

Thank you for contributing to `ravitemer/mcp-registry`! Please read [CONTRIBUTING.md](../CONTRIBUTING.md) before submitting.

### Summary
- **Server Name:**
- **Server ID (`servers/<id>.yaml`):**
- **Official Registry Name (if published on `registry.modelcontextprotocol.io`):**
- **Type:** [ ] First-party official vendor server  [ ] Community open-source server  [ ] Update / bug fix

### Verification Checklist
- [ ] I created the file using `npm run new-server` or `npm run import` (or followed the schema in `schemas/server-entry.js`).
- [ ] I ran `npm run all` locally and all tests, schema checks, and build passed.
- [ ] I ran `npm run check-health -- --server <id>` and verified that all packages/URLs are live.
- [ ] I left `official`, `verified`, `featured`, and `sponsored` as `false` (maintainers set these during review).
- [ ] This server is actively maintained, genuinely useful to developers/users, and not a promotional wrapper or affiliate proxy.
- [ ] All sensitive API keys/tokens use `${UPPER_CASE}` placeholders with `secret: true` (no hardcoded credentials).
