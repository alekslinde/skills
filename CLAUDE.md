# skills — Claude Config

## Project Context

**Stack:** agent skills (Markdown) packaged as Claude Code plugins, plus Node `.mjs` scripts
**Package manager:** none. No `package.json`; scripts run with `node`

## Project Structure

```
plugins/<name>/
  .claude-plugin/plugin.json
  skills/<skill>/SKILL.md     ← keep short
  skills/<skill>/references/  ← long material
  skills/<skill>/scripts/     ← shipped to users
.claude-plugin/marketplace.json
scripts/                      ← repo checks
tests/scripts.test.mjs
```

## Conventions

- Scripts stay dependency-free and run on Node 20.11+; users have no install step
- Audit scripts are read-only. Anything that deletes is a dry run unless `--apply` is passed
- Skills follow: audit → ask → recommend → apply only after approval
- Shared wording is copied into each `SKILL.md` that needs it, on purpose. Change it in `scripts/check-shared-blocks.mjs` and in every copy
- A skill that reads repository or GitHub text needs the untrusted-content rule; add it to that block's `only` list in the same script
- Any change under `plugins/<name>/` needs a `version` bump in its `plugin.json` and a line under `[Unreleased]` in `CHANGELOG.md`
- A new plugin also needs a `marketplace.json` entry (same name), a README table row and both README install mentions
- Don't paste in third-party text unless its licence allows it and `NOTICE` credits it

## Git

- Commits: `<type>(<scope>): <description>`
- Scope is the plugin name; `repo` for checks, policies and CI
- Branches: `<type>/<short-description>`

## Commands to Know

```bash
node scripts/check-repo.mjs --base main
node scripts/check-shared-blocks.mjs
node --test tests/scripts.test.mjs
claude plugin validate .
claude plugin validate plugins/<name>
pipx run reuse lint
```

## Notes

- `CONTRIBUTING.md` is the public contract for the same conventions. Change both together.
- Branch from `main`, open PRs against it.
