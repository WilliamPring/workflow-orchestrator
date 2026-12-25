# Changelog

Versions follow [semver](https://semver.org/):
- **Major:** the tool's parameters or results change in a way callers must adapt to.
- **Minor:** a new feature.
- **Patch:** a fix or a docs-only change.

Each step in [docs/local-model-prompts.md](docs/local-model-prompts.md) names the version it should bump to.

## 1.0.1 (2026-12-25)

Docs only; no code changes.
- New [docs/usage.md](docs/usage.md): how to call the tool, every parameter, every status, the run folder, recovery, and running locally.
- README rewritten as the user guide, with an honest status table: the engine is built, but the DSH tool still runs the old code until step 1.
- GAPS.md now shows each gap's real status, and corrects an earlier claim that an approval API was in use.
- New [docs/local-model-prompts.md](docs/local-model-prompts.md): step-by-step build prompts for a local model, each naming its version bump.
- PLAN.md marked as superseded; the architecture doc and context-management doc link to the new docs.

## 1.0.0

- Initial plugin: the old single-file tool, plus the workflow engine, cost model and tests (commit 502008d).
