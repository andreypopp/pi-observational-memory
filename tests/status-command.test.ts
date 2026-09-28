import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promotedLineTokens, renderPromotedMemory } from "../src/project-memory/memory-file.js";
import { describe, expect, it, vi } from "vitest";

import { registerStatusCommand } from "../src/commands/status.js";
import {
	compactionEntry,
	memoryDetails,
	observation,
	observationsDroppedEntry,
	observationsRecordedEntry,
	oldV2CompactionDetails,
	oldV2ObservationEntry,
	reflection,
	reflectionsDroppedEntry,
	reflectionsRecordedEntry,
	rawMessage,
	textCustomMessage,
	type TestEntry,
} from "./fixtures/session.js";

function baseConfig() {
	return {
		observeAfterTokens: 10,
		reflectAfterTokens: 20,
		compactAfterTokens: 30,
		observationsPoolMaxTokens: 40,
		observationsPoolTargetTokens: 20,
		passive: false,
	};
}

function setup(args: { entries: TestEntry[]; runtime?: Partial<any>; model?: unknown; contextUsage?: unknown; cwd?: string }) {
	let handler: ((args: unknown, ctx: any) => Promise<void>) | undefined;
	const pi = {
		registerCommand: vi.fn((name: string, command: { handler: typeof handler }) => {
			expect(name).toBe("om:status");
			handler = command.handler;
		}),
	};
	const runtime = {
		ensureConfig: vi.fn(),
		config: baseConfig(),
		consolidationInFlight: false,
		consolidationPhase: undefined,
		compactInFlight: false,
		compactHookInFlight: false,
		lastObserverError: undefined,
		lastReflectorError: undefined,
		lastReviewError: undefined,
		lastDropperError: undefined,
		resolveModel: vi.fn(async () => ({ ok: false, reason: "no model" })),
		resolveReflectorModel: vi.fn(async () => ({ ok: false, reason: "no reflector model" })),
		...args.runtime,
	};
	registerStatusCommand(pi as any, runtime as any);
	if (!handler) throw new Error("status handler not registered");
	const notify = vi.fn();
	const ctx = {
		cwd: args.cwd ?? "/tmp/project",
		ui: { notify },
		sessionManager: { getBranch: () => args.entries },
		model: args.model,
		getContextUsage: () => args.contextUsage,
	};
	const run = async () => {
		await handler!(undefined, ctx);
		return notify.mock.calls.at(-1)?.[0] as string;
	};
	return { run, notify, runtime };
}

describe("V3 /om:status", () => {
	it("shows the promoted lines only when the project has a .memory.md", async () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "om-status-")));
		try {
			mkdirSync(join(dir, ".git"));
			writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
			mkdirSync(join(dir, "sub"));
			writeFileSync(join(dir, "AGENTS.md"), "# Rules\n");
			const without = await setup({ entries: [], cwd: join(dir, "sub") }).run();
			expect(without).not.toContain("Promoted:");

			const lines = ["- [aaaaaaaaaaaa] Fact A", "- [bbbbbbbbbbbb] Fact B"];
			writeFileSync(join(dir, ".memory.md"), renderPromotedMemory(lines));
			const output = await setup({ entries: [], cwd: join(dir, "sub") }).run();
			expect(output).toContain(`Promoted: 2 lines (~${promotedLineTokens(lines)} tokens) in ../.memory.md`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("renders concise no-memory status without V2 committed/pending language", async () => {
		const output = await setup({ entries: [] }).run();

		expect(output).toContain("── Memory ──");
		expect(output).toContain("Observations: 0 recorded / 0 dropped / 0 active / 0 visible");
		expect(output).toContain("Reflections:  0 recorded / 0 visible");
		expect(output).toContain("Next observation:");
		expect(output).toContain("Next compaction:");
		expect(output).not.toContain("Visible:");
		expect(output).not.toContain("Drift:");
		expect(output).not.toContain("committed");
		expect(output).not.toContain("pending");
	});

	it("reports V3 ledger counts, visible/full drift, and ignores old V2 memory", async () => {
		const obsA = observation("aaaaaaaaaaaa", { tokenCount: 5 });
		const obsB = observation("bbbbbbbbbbbb", { tokenCount: 7 });
		const ref = reflection("eeeeeeeeeeee", ["bbbbbbbbbbbb"], { tokenCount: 3 });
		const entries = [
			textCustomMessage("raw-1", "aaaa"),
			oldV2ObservationEntry("v2-obs"),
			compactionEntry("cmp-v2", { firstKeptEntryId: "raw-1", details: oldV2CompactionDetails() }),
			compactionEntry("cmp-visible", { firstKeptEntryId: "raw-1", details: memoryDetails({ observations: [obsA], reflections: [] }) }),
			observationsRecordedEntry("om-obs", { observations: [obsA, obsB], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-ref", { reflections: [ref], coversUpToId: "om-obs" }),
			observationsDroppedEntry("om-drop", { observationIds: ["aaaaaaaaaaaa"], coversUpToId: "om-ref" }),
		];

		const output = await setup({ entries }).run();

		expect(output).toContain("Observations: 2 recorded / 1 dropped / 1 active / 1 visible +1 -1");
		expect(output).toContain("Reflections:  1 recorded / 0 visible +1");
		expect(output).toContain("Visible observation pool: ~5 / 40 tokens (13%)");
		// Active pool counts the full rendered line (id + timestamp + relevance + content).
		expect(output).toContain("Active observation pool: ~19 / 20 target tokens (95%)");
		expect(output).not.toContain("Visible:");
		expect(output).not.toContain("Drift:");
		expect(output).not.toContain("full truth");
		expect(output).not.toContain("v2-obs");
		expect(output).not.toContain("observational-memory");
	});

	it("shows separate progress clocks, visible pool, active observation pool, and reflection pool", async () => {
		const obs = observation("aaaaaaaaaaaa", { tokenCount: 5 });
		const ref = reflection("eeeeeeeeeeee", ["aaaaaaaaaaaa"], { tokenCount: 3 });
		const entries = [
			textCustomMessage("raw-1", "aaaaaaaa"),
			observationsRecordedEntry("om-obs", { observations: [obs], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-ref", { reflections: [ref], coversUpToId: "raw-1" }),
			textCustomMessage("raw-2", "bbbbbbbb"),
			compactionEntry("cmp", { firstKeptEntryId: "raw-2", details: memoryDetails({ observations: [obs], reflections: [ref] }) }),
		];

		const output = await setup({ entries }).run();

		expect(output).toContain("Next observation:");
		expect(output).toContain("/ 10 tokens");
		expect(output).toContain("Next reflection:");
		expect(output).toContain("/ 20 observed tokens");
		expect(output).toContain("Next compaction:");
		expect(output).toContain("/ 30 observed source tokens");
		expect(output).toContain("Visible observation pool: ~5 / 40 tokens (13%)");
		// Active pool counts the full rendered line, unlike the visible pool's stored tokenCount.
		expect(output).toContain("Active observation pool: ~19 / 20 target tokens (95%)");
		expect(output).toContain("Reflection pool:         ~3 tokens");
		expect(output).not.toContain("Observation pool:");
		expect(output).not.toContain("Full fold pool:");
		expect(output).not.toContain("visible observation tokens");
	});

	it("shows raw source progress and ignores provider context", async () => {
		const entries = [
			compactionEntry("cmp-1", { firstKeptEntryId: "raw-1" }),
			rawMessage("assistant-1", "done", {
				message: { role: "assistant", content: "done", stopReason: "end_turn", usage: { totalTokens: 60072 } },
			}),
			textCustomMessage("raw-1", "aaaaaaaaaaaa"),
			observationsRecordedEntry("om-cov", { observations: [observation("aaaaaaaaaaaa")], coversUpToId: "raw-1" }),
		];

		const output = await setup({
			entries,
			contextUsage: { tokens: 135636, contextWindow: 200000 },
		}).run();

		expect(output).toContain("Next compaction:  ~3 / 30 observed source tokens");
		expect(output).toContain("Observer backlog: ~0 unobserved source tokens since the compaction boundary");
	});

	it("counts only observed source tokens toward the next compaction and reports the unobserved backlog", async () => {
		const entries = [
			compactionEntry("cmp-1", { firstKeptEntryId: "raw-1" }),
			textCustomMessage("raw-1", "aaaaaaaaaaaa"),
			observationsRecordedEntry("om-cov", { observations: [observation("aaaaaaaaaaaa")], coversUpToId: "raw-1" }),
			textCustomMessage("raw-2", "bbbbbbbbbbbbbbbb"),
		];

		const output = await setup({ entries }).run();

		expect(output).toContain("Next compaction:  ~3 / 30 observed source tokens (10%)");
		expect(output).toContain("Observer backlog: ~4 unobserved source tokens since the compaction boundary");
	});

	it("shows over-target active observation pool in the Activity section", async () => {
		// Pad content so the rendered line is exactly 25 tokens (100 chars).
		const obs = observation("aaaaaaaaaaaa", { content: "x".repeat(51) });
		const entries = [
			textCustomMessage("raw-1", "aaaaaaaa"),
			observationsRecordedEntry("om-obs", { observations: [obs], coversUpToId: "raw-1" }),
		];

		const output = await setup({ entries }).run();

		expect(output).toContain("Active observation pool: ~25 / 20 target tokens (125%)");
	});

	it("shows passive mode, consolidation in flight, compaction in flight, and stage-specific last errors", async () => {
		const output = await setup({
			entries: [],
			runtime: {
				config: { observeAfterTokens: 10, reflectAfterTokens: 20, compactAfterTokens: 30, observationsPoolMaxTokens: 40, observationsPoolTargetTokens: 20, passive: true },
				consolidationInFlight: true,
				consolidationPhase: "reflector",
				compactInFlight: true,
				compactHookInFlight: true,
				lastObserverError: "observer failed",
				lastReflectorError: "reflect failed",
				lastReviewError: "review failed",
				lastDropperError: "drop failed",
			},
		}).run();

		expect(output).toContain("Passive: automatic memory workers and auto-compaction disabled");
		expect(output).toContain("Consolidation: running (reflector)");
		expect(output).not.toContain("Observer: running");
		expect(output).not.toContain("Reflect/drop: running");
		expect(output).toContain("Auto-compaction: running");
		expect(output).toContain("Compaction hook: running");
		expect(output).toContain("Observer: observer failed");
		expect(output).toContain("Reflector: reflect failed");
		expect(output).toContain("Review: review failed");
		expect(output).toContain("Dropper: drop failed");
	});

	it("shows consolidation in flight without phase when phase is unavailable", async () => {
		const output = await setup({ entries: [], runtime: { consolidationInFlight: true } }).run();

		expect(output).toContain("Consolidation: running");
		expect(output).not.toContain("Consolidation: running (");
	});

	describe("ratio mode", () => {
		it("shows the context-window-scaled threshold in the Next compaction line", async () => {
			const output = await setup({
				entries: [],
				runtime: {
					config: {
						observeAfterTokens: 10,
						reflectAfterTokens: 20,
						compactAfterTokens: 30,
						compactAfterTokensMode: "ratio",
						compactAfterTokensRatio: 0.5,
						observationsPoolMaxTokens: 40,
						observationsPoolTargetTokens: 20,
						passive: false,
					},
				},
				model: { contextWindow: 1_000_000 },
				contextUsage: { tokens: null, contextWindow: 1_000_000 },
			}).run();

			expect(output).toContain("Next compaction:  ~0 / 500,000 observed source tokens (0%)");
		});

		it("uses model contextWindow in ratio mode", async () => {
			const output = await setup({
				entries: [],
				runtime: {
					config: {
						observeAfterTokens: 10,
						reflectAfterTokens: 20,
						compactAfterTokens: 30,
						compactAfterTokensMode: "ratio",
						compactAfterTokensRatio: 0.5,
						observationsPoolMaxTokens: 40,
						observationsPoolTargetTokens: 20,
						passive: false,
					},
				},
				model: { contextWindow: 100_000 },
				contextUsage: { tokens: null, contextWindow: 200_000 },
			}).run();

			expect(output).toContain("Next compaction:  ~0 / 50,000 observed source tokens (0%)");
		});

		it("falls back to calibrated threshold when model is unavailable in ratio mode", async () => {
			const output = await setup({
				entries: [],
				runtime: {
					config: {
						observeAfterTokens: 10,
						reflectAfterTokens: 20,
						compactAfterTokens: 30,
						compactAfterTokensMode: "ratio",
						compactAfterTokensRatio: 0.5,
						observationsPoolMaxTokens: 40,
						observationsPoolTargetTokens: 20,
						passive: false,
					},
				},
				model: undefined,
			}).run();

			expect(output).toContain("Next compaction:  ~0 / 30 observed source tokens (0%)");
		});

		it("falls back to calibrated threshold when contextWindow is zero in ratio mode", async () => {
			const output = await setup({
				entries: [],
				runtime: {
					config: {
						observeAfterTokens: 10,
						reflectAfterTokens: 20,
						compactAfterTokens: 30,
						compactAfterTokensMode: "ratio",
						compactAfterTokensRatio: 0.5,
						observationsPoolMaxTokens: 40,
						observationsPoolTargetTokens: 20,
						passive: false,
					},
				},
				model: { contextWindow: 0 },
			}).run();

			expect(output).toContain("Next compaction:  ~0 / 30 observed source tokens (0%)");
		});
	});

	it("reports retired reflections and retirement drift only when retirements exist", async () => {
		const obs = observation("aaaaaaaaaaaa", { tokenCount: 5 });
		const kept = reflection("eeeeeeeeeeee", ["aaaaaaaaaaaa"], { tokenCount: 3 });
		const retired = reflection("ffffffffffff", ["aaaaaaaaaaaa"], { tokenCount: 3 });
		const base = [
			textCustomMessage("raw-1", "aaaa"),
			observationsRecordedEntry("om-obs", { observations: [obs], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-ref", { reflections: [kept, retired], coversUpToId: "raw-1" }),
			compactionEntry("cmp", { firstKeptEntryId: "raw-1", details: memoryDetails({ fullFold: true, observations: [obs], reflections: [kept, retired] }) }),
		];

		expect(await setup({ entries: base }).run()).toContain("Reflections:  2 recorded / 2 visible\n");

		const output = await setup({
			entries: [...base, reflectionsDroppedEntry("om-retire", { reflectionIds: ["ffffffffffff"], coversUpToId: "raw-1" })],
		}).run();

		expect(output).toContain("Reflections:  2 recorded / 1 retired / 1 active / 2 visible -1\n");
	});

	it("shows the project context line only when the reflector would see files", async () => {
		const files = [{ path: "/repo/AGENTS.md", content: "a".repeat(400) }, { path: "/repo/pkg/AGENTS.md", content: "b".repeat(400) }];
		const withFiles = await setup({ entries: [], runtime: { projectContext: { files: files, source: "snapshot" } } }).run();
		const capped = await setup({ entries: [], runtime: { projectContext: { files: files, source: "snapshot" }, config: { ...baseConfig(), projectContextMaxTokens: 150 } } }).run();
		const none = await setup({ entries: [], runtime: { projectContext: { files: [], source: "snapshot" } } }).run();
		const off = await setup({ entries: [], runtime: { projectContext: { files: files, source: "snapshot" }, config: { ...baseConfig(), projectContext: false } } }).run();

		expect(withFiles).toMatch(/Project context: 2 file\(s\), ~2\d\d tokens\n/);
		expect(capped).toMatch(/Project context: 1 file\(s\), ~1\d\d tokens \(1 omitted\)/);
		expect(none).not.toContain("Project context");
		expect(off).not.toContain("Project context");
	});

	it("caps project context by the window of the model the reflector resolves to", async () => {
		// ~30k tokens: over the 20k default cap, under 10% of a 1M window.
		const files = [{ path: "/repo/AGENTS.md", content: "a".repeat(60_000) }, { path: "/repo/pkg/AGENTS.md", content: "b".repeat(60_000) }];
		const projectContext = { files, source: "snapshot" };
		const wide = { ok: true, model: { contextWindow: 1_000_000 } };
		const failed = { ok: false, reason: "unavailable" };
		const reflectorConfig = { ...baseConfig(), reflectorModel: { provider: "p", id: "reflector" } };

		const viaReflector = setup({ entries: [], runtime: { projectContext, config: reflectorConfig, resolveReflectorModel: vi.fn(async () => wide) } });
		const viaMemoryModel = setup({ entries: [], runtime: { projectContext, config: reflectorConfig, resolveModel: vi.fn(async () => wide) } });
		const unresolved = setup({ entries: [], runtime: { projectContext, config: reflectorConfig, resolveModel: vi.fn(async () => failed) } });
		const noReflectorModel = setup({ entries: [], runtime: { projectContext, resolveModel: vi.fn(async () => wide), resolveReflectorModel: vi.fn(async () => wide) } });

		expect(await viaReflector.run()).toMatch(/Project context: 2 file\(s\), ~30,\d{3} tokens\n/);
		expect(await viaMemoryModel.run()).toMatch(/Project context: 2 file\(s\), ~30,\d{3} tokens\n/);
		expect(await unresolved.run()).toMatch(/Project context: 1 file\(s\), ~15,\d{3} tokens \(1 omitted\)/);
		expect(await noReflectorModel.run()).toMatch(/Project context: 2 file\(s\), ~30,\d{3} tokens\n/);
		expect(noReflectorModel.runtime.resolveReflectorModel).not.toHaveBeenCalled();
	});
});

