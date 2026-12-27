# npm Publish Guide (Checklist)

> **Important:** Do **not** publish to npm or create a GitHub release without explicit owner confirmation.

## 1. Pre-publish Verification

Run from the repository root (`mcp-clinic`):

```bash
npm ci
npm run typecheck
npm run build
npm test
```

Verify the tarball contents before publishing:

```bash
npm pack --dry-run
```

Confirm that the archive includes **only**:
- `dist/`
- `skills/`
- `README.md`
- `README_CN.md`
- `LICENSE`
- `package.json`

Make sure **none** of the following are included: `tests/`, `docs/`, `.github/`, temp reports, or any personal paths/tokens.

## 2. Quick Sanity Checks

- Confirm `package.json` metadata (`name`, `version`, `bin`, `main`, `types`, `repository`, `license`, `engines`).
- Confirm `dist/cli.js` starts with `#!/usr/bin/env node`.
- Test the CLI locally from the built output:
  ```bash
  node dist/cli.js --version
  node dist/cli.js --help
  ```
- Confirm git working tree is clean and on the release commit/tag.

## 3. Check Package Name Availability & Auth

```bash
npm view mcp-clinic
npm login
npm whoami
```

If `mcp-clinic` is already taken on npm, pick an available scoped/unscoped name and update `package.json` + docs before publishing.

## 4. Publish (Owner Confirmation Required)

```bash
npm publish --access public
```

For scoped packages (`@scope/mcp-clinic`), `--access public` is required on the first publish.

## 5. Post-publish Verification & GitHub Release

1. Verify the published package via `npx`:
   ```bash
   npx --yes mcp-clinic@0.1.0 --version
   npx --yes mcp-clinic@0.1.0 --help
   ```
2. Tag and push the release commit:
   ```bash
   git tag v0.1.0
   git push origin main --tags
   ```
3. Create the GitHub Release for `v0.1.0` using the `0.1.0` section from `CHANGELOG.md` as the release notes.
4. Optionally configure npm provenance or Trusted Publishing (OIDC) in GitHub Actions for future releases.
