# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

- Add durable project-specific notes here as they are discovered through real work.

## Model auth (OAuth vs API key)

`src/runtime.ts` `resolveModel` must accept auth that carries EITHER an `apiKey` OR non-empty
`headers` (e.g. `Authorization: Bearer …`). Pi's OAuth providers (kimi-coding, xai, openai-codex,
anthropic OAuth, …) return headers-only auth from `getApiKeyAndHeaders`, and pi-ai providers treat a
caller-supplied `Authorization` header as a substitute apiKey. The acceptance rule mirrors pi's own
`AgentSession._getRequiredRequestAuth` (`result.auth.apiKey || result.auth.headers`). Do not
re-introduce a hard `apiKey` requirement — it breaks compaction/consolidation for every OAuth model.
Tests: `npm test` (vitest); typecheck: `npm run typecheck`.

## Fallback model (`fallbackModel`)

`config.fallbackModel` is a second memory-worker model. It is tried in two places, both in
`src/runtime.ts` + `src/hooks/consolidation-trigger.ts`:

- Resolution (`Runtime.resolveModel` → `resolveFallbackModel`): used when the primary memory model
  (config `model`, else session model) is missing from the registry or has no usable auth.
- Runtime (`runStageWithFallback`): a worker stage that throws is retried once with the fallback.

`makeModelResolver` caches the fallback for the rest of the pass once it resolves, and a stage whose
result already carries `fallbackUsed: true` is never retried again. Keep `resolveCandidate` as the
single place that applies Pi's auth acceptance rule — both the primary and fallback paths must share
it. Do not make the fallback mandatory: with none configured, the previous skip/fail-safe behavior
must be byte-for-byte unchanged (covered by `tests/runtime.test.ts` and `tests/consolidation-trigger.test.ts`).

`config.reflectorModel` is a reflector-only override resolved first by `makeModelResolver` for the reflector
stage (`Runtime.resolveReflectorModel`, same `resolveCandidate` rule); when it fails to resolve, the reflector
takes the normal primary→fallback path. Unset, nothing changes.

## Prebuilt extension entry

`pi.extensions` loads the committed prebuilt module at `dist/index.ts`, so `src/` edits need
`npm run build` before committing; CI rebuilds the module and fails when `dist/` is stale (a base
branch that moved and changed `src/` also needs a merge + rebuild). Keep the output's `.ts`
extension and the host packages external — `scripts/build.js` explains why.

## Worker instructions on claude-bridge models

Pi 0.87's agent loop reads the system prompt only from leading `role: "system"` transcript messages;
`AgentContext.systemPrompt` is ignored. pi-claude-bridge, however, never forwards a system prompt it did
not record from `before_agent_start`: it fails the call instead. So `src/agents/worker-prompt.ts`
`workerMessages` sends worker instructions as a system message, except on claude-bridge models
(`model.baseUrl === "claude-bridge"`), where they open the user message. All three workers build their
opening messages through it; covered by `tests/worker-prompt.test.ts`.

## Reflection retirement

`om.reflections.dropped` (`reflectionIds`, optional `replacedBy` or `kind`) is a permanent tombstone for reflections
(except kind `project-instructions`, see below); a
replacing reflection lists what it replaced in `Reflection.replaces`. `foldLedger` keeps every record in
`reflections` and exposes `activeReflections`: every worker input, dropper coverage, status/view count and
projection must use active reflections, while recall resolves retired ids. Projections gate retirements on the
reflections boundary, so normal compactions keep them frozen until a full fold; retirement adds no trigger.
Retirements come from the reflector's second "review" call (`src/agents/reviewer`), which runs in
the reflector stage only after crystallize recorded something (or with `forceReflection`). Its id and collision
rules live in code, not the prompt. Crystallize dedupes against retired ids too.
Sessions without retirements must stay byte-for-byte unchanged (tests assert this across projection, status,
recall and worker inputs).

## Project context for the reflector

Both reflector calls (crystallize and review) get the session's context files as a `PROJECT INSTRUCTIONS` block at the top
of the user message; observer and dropper never do. Sources, in order: `before_agent_start` snapshot, `/om:reflect`'s
guarded `ctx.getSystemPromptOptions()` refresh, else Pi's exported `loadProjectContextFiles` (`src/hooks/project-context.ts`).
No files or `projectContext: false` must leave worker inputs byte-for-byte unchanged. Review retirements carry a `kind`;
`project-instructions` is the one reversible retirement: a later recording of the id re-activates it in fold, projections
and recall (`src/session-ledger/fold.ts`), and crystallize's duplicate check excludes such ids. `vitest.config.ts` points
`PI_CODING_AGENT_DIR` at a missing dir so the loader fallback never reads the user's real files in tests.

## /om:reflect

`src/commands/reflect.ts` refuses unless `ctx.isIdle()` (Pi's `compact()` aborts a running turn), sets a one-shot
`runtime.reflectRequest` and calls `ctx.compact()` without awaiting it. The compaction hook consumes the request and runs a forced consolidation pass under the
consolidation lock. Every entry the pass writes is capped at `firstKeptEntryId` via `ConsolidationOptions.coverageLimitId`,
then the hook full-folds the live branch. OM can only learn the cut inside `session_before_compact`, so the pass
must stay in the hook.

## /om:promote

`src/commands/promote.ts` + `src/project-memory/` + `src/agents/promoter`. Writes only `.memory.md` (OM-owned: fixed
header + `- [id] content` lines, rendered whole, deleted when empty; `project-memory/memory-file.ts`) at the repo root
(main worktree root from a linked worktree, see `project-memory/target.ts`), never AGENTS.md, and adds `.memory/<id>.md`
files, never rewriting existing ones; it removes the `<id>.md` files the new lines no longer reach (`reachableMemoryIds`,
shown in the preview; git history keeps them). Promoted reflections are retired with kind `promoted`, reversible like
`project-instructions` and never offered to the reviewer. Pi never loads `.memory.md`: OM's `before_agent_start` handler
(`hooks/project-context.ts`) pushes a fresh read onto `event.systemPromptOptions.contextFiles` and the snapshot filters it
out; `resolveProjectContextFiles` appends the same fresh read for workers. Off with `promotedMemory: false` or `-nc`.
Recall falls back to the nearest `.memory/` only for ids not on the branch; with no `.memory.md` lines and no store,
recall/status/prompt/worker inputs must stay byte-for-byte unchanged. Tests use temp dirs only.

## /om:ground

`src/commands/ground.ts`: an /om:reflect request carrying `grounding` + `onProgress`; the pipeline passes them only to the
review (`runReviewStep`), which then gets Pi's read/grep/find/ls/bash tools at the promote target root
(`agents/reviewer/repo-tools.ts`, bash timeout-capped, prompt-only read-only), `GROUNDING_SYSTEM`, the `.memory.md` lines and
`revise_promoted_block`. `.memory.md` revisions are applied after the compaction via `/om:promote`'s plan/apply
(`project-memory/ground.ts`). `reason` on `om.reflections.dropped` is written only by grounding; fold/projection ignore
it, recall shows it. Without `grounding`, review inputs, schema and ledger entries must stay byte-for-byte unchanged.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.

<!-- opm:managed:start -->
- The user prefers narrow fixes that preserve unrelated improvements. For ambiguous semantics, the user wants options and tradeoffs first, then autonomous implementation, validation, and a focused pull request.
- Compaction, consolidation, and memory storage use separate token domains. `compactAfterTokens` measures estimated source entries after the compaction boundary, while observation and reflection scheduling can use provider deltas. Pool, serialized-input, stored-memory, and output limits use local estimates. Changes to token accounting must align the trigger, status, documentation, and tests. The diagnostic runbook is `.pi/skills/diagnose-compaction-trigger`.
- Pi exposes aggregate active-context usage, not exact token attribution for an entry or entry-ID range. Its exported range-capable estimator uses a character heuristic, so provider context cannot replace raw-entry counting without changing semantics.
- Pi context pressure and compactable history are separate conditions. Extension-requested `ctx.compact()` can fail before `session_before_compact` when Pi finds no removable range, while Pi-native compaction handles this path separately.
- `firstKeptEntryId` is a retention boundary, not a zero-progress boundary. Retained source entries can already exceed `compactAfterTokens`, so cadence changes must test consecutive post-success turns and distinguish successful repetition from failed-attempt backoff.
- Compaction must never discard source entries observation coverage has not reached. The proactive trigger counts observed tokens only (`observedTokensSinceLastCompaction`), and `session_before_compact` either moves `firstKeptEntryId` back to the turn containing the first unobserved entry (folding through the coverage marker, within `compactionMaxRetainedTokens`) or declines ownership so Pi's native summarizer runs. Pi honors an extension-supplied `firstKeptEntryId`; keep it on a valid cut point (user/assistant message, never a tool result) so no tool result is orphaned. Observer/reflector due-checks take the larger of the raw uncovered backlog and the provider delta: the delta alone starves coverage that fell behind a compaction.
- `consolidateWhenIdle` moves worker launches to `agent_settled` and aborts in-flight runs on `agent_start` via `runtime.consolidationAbortController`; stages must check `wasAborted` before recording errors or notifying, and `maybeTriggerCompaction` runs after the idle run so compaction is not starved.
- Compaction summary size is budgeted (`renderSummaryWithBudget`, `compactionSummaryMaxTokens`); `details` still carry the full projection. Before retaining/delegating, the hook runs the observer synchronously on the unobserved gap (`compaction-catch-up.ts`, `compactionCatchUpMaxChunks`) only when coverage exists and no background consolidation is in flight; it appends coverage per recorded chunk and re-resolves the cut from a fresh `getBranch()`.
- A moved cut has two boundaries: retention (`firstKeptEntryId`, persisted by Pi) and fold (`details.foldThroughEntryId`). `latestFullFoldBoundaryId` must use the fold boundary, or a later compaction re-applies a different set of drops/reflections. Coverage markers are positional claims: any worker that appends one must have read every source entry after the previous marker.
<!-- opm:managed:end -->
