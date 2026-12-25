Dev Workflow Orchestrator — Architecture Upgrade

We are extending an existing DSH plugin called Dev Workflow Orchestrator.

Existing functionality

The plugin currently supports:

Plan
Implement
Review
Fix
Verify

It supports configurable models:

plan_model
implement_model

Previous changes introduced:

src/cli.js
src/config.js
src/index.js
src/tools/workflow-orchestrator.js

These changes must be inspected and preserved.

Runtime environment
DSH Web / DeepSeek Harness
OpenAI-compatible model API
llama.cpp server at 127.0.0.1:8080
Multiple models configured through models.ini
--models-max 1
AMD Radeon RX 9070 XT
DSH conversations are currently created manually.
New architectural objective

Extend the existing plugin with feature-based workflow orchestration and persistent session continuity.

The plugin must support:

Breaking large development requests into independent features.
Tracking feature status and dependencies.
Persistent workflow state across DSH conversations.
Automatic handoff generation.
Workflow resumption from a new conversation.
Model routing for each workflow phase.
Context monitoring where reliable telemetry is available.
Recovery from interrupted workflows.
Git checkpoints with configurable approval.
Critical architectural requirements
Do not assume DSH exposes a conversation creation API.
Do not attempt to manipulate DSH browser sessions.
Do not confuse workflow sessions with DSH conversations.
Do not assume llama.cpp inference sessions are persistent across model switches.
Support one active model at a time.
Preserve existing plugin functionality and backward compatibility.
Make the repository the source of truth.
Never lose uncommitted changes during recovery.
First task: Architecture assessment ONLY

Do not modify files yet.

Inspect the existing repository, including:

Current file structure.
Existing workflow orchestration.
Configuration system.
State persistence implementation.
Model invocation mechanism.
Existing tests.
Plugin tool registration.

Then produce:

Current architecture summary.
Identified architectural gaps.
Proposed module structure.
Data model for workflows, features and handoffs.
Model adapter design.
Incremental implementation plan.
Potential compatibility issues.

Keep your response under 3,000 tokens.

Do not implement anything until the architecture assessment is complete and approved.