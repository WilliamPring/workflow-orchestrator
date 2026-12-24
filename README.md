# Dev Workflow Orchestrator

A DSH plugin that orchestrates development workflows with configurable models for different phases: planning, implementation, review, and iterative fixes.

## Workflow Phases

1. **Plan** - Explore codebase and generate implementation plan
2. **Implement** - Build features following project patterns
3. **Review** - Critical review of changes with severity-based findings
4. **Fix** - Iterative fix cycles until quality threshold is met
5. **Verify** - Final test suite and build verification

## Model Configuration

The plugin supports configurable models for each phase:

- `plan_model` - Model for planning and review phases
- `implement_model` - Model for implementation and fix phases

Defaults are provided but can be overridden per-call or set in plugin settings.

## Installation

Install from the local repository:

```bash
# Clone this repo
git clone https://github.com/apptray/dev-workflow-orchestrator.git

# Install as DSH plugin bundle
dsh plugin install file:///path/to/dev-workflow-orchestrator
```

Or install directly from the plugin manager.

## Usage

Basic usage with defaults:

```json
{
  "tool": "workflow-orchestrator",
  "parameters": {
    "task": "Implement feature X with acceptance criteria Y and Z"
  }
}
```

Customize models:

```json
{
  "tool": "workflow-orchestrator",
  "parameters": {
    "task": "Implement feature X",
    "plan_model": "deepseek/deepseek-reasoner",
    "implement_model": "qwen/qwen3-coder"
  }
}
```

## Development

### Running Tests

```bash
npm test
```

### Building

```bash
npm run build
```

## License

MIT# workflow-orchestrator
# workflow-orchestrator
