## Summary

- What does this change do, and why?

## Verification

- [ ] `bun run check`
- [ ] `bun run format:check`
- [ ] `bun run test`
- [ ] `cd python && uv run --frozen ruff check && uv run --frozen ruff format --check && uv run --frozen mypy && uv run --frozen pytest` (if touching `python/`)

> Note: Pull requests are validated here, imported into our internal CI for end-to-end verification, and mirrored back to `main` preserving your commit authorship.
