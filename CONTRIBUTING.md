# Contributing

Thank you for contributing to Measured Intelligence.

## Prerequisites

- [Bun](https://bun.sh/) matching the `packageManager` version in `package.json`
- [Node.js](https://nodejs.org/) 22 or later
- [uv](https://docs.astral.sh/uv/) for Python SDK development (Python 3.10+)

## Local setup

Install workspace dependencies from the repository root:

```sh
bun install
```

Install Python SDK dependencies in `python/`:

```sh
cd python
uv sync --frozen
```

## Running checks, formatting, and tests

### TypeScript packages (`packages/evals-core`, `packages/datasets-core`, `packages/ingest-core`, `packages/api`, `packages/sdk`)

```sh
bun run check
bun run format:check
bun run test
bun run build:sdk
```

To format files in place:

```sh
bun run format
```

### Python SDK (`python/`)

```sh
cd python
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```

## Pull request workflow

1. Fork `MeasuredIntelligence/measuredintelligence` and create a branch from `main`.
2. Make focused changes, add or update tests, and run the checks above locally.
3. Open a pull request against `main`. Public CI runs TypeScript type-checking, formatting checks, unit tests, SDK
   builds, and Python linting, typing, and tests.
4. Once public CI passes and maintainers approve the pull request, maintainers import the change into internal CI for
   full integration and end-to-end verification across the platform.
5. After internal verification succeeds, the change is mirrored back to `main`, preserving your original commit
   authorship.

## License

By submitting a contribution to this repository, you agree that your contribution is licensed under the Apache License,
Version 2.0 (see [`LICENSE`](./LICENSE)).
