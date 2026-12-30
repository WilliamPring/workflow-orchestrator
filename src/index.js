// workflow-orchestrator: DSH host adapter for the 3-model development workflow engine.
//
// The engine (src/workflow.js) is DSH-agnostic; this entry registers the
// workflow-orchestrator tool, which drives the engine through the subagents
// service. Tunables live in the plugin Config below.

import z from "@deepseek-ai/schemastery";

import { defineWorkflowTool } from "./tools/workflow-orchestrator.js";

export const inject = ["tools", "subagents"];

export const Config = z.object({
  /** Subagent provider used for every workflow child. */
  provider: z.string().default("spawn"),
  /** Profile-wide default plan/review/verify model route (provider/model). */
  plan_model: z.string(),
  /** Profile-wide default implement/fix model route (provider/model). */
  implement_model: z.string(),
  /** Skip the plan approval gate for every run. */
  auto_approve: z.boolean().default(false),
  /** Delay between subagent retry attempts, in milliseconds. */
  retry_delay_ms: z.number().default(1000),
});

export function apply(ctx, config) {
  ctx.effect(() => ctx.tools.register(defineWorkflowTool(ctx, config)));
}