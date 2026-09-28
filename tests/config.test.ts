import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ agentDir: "" }));

vi.mock("@earendil-works/pi-coding-agent", () => ({
	getAgentDir: () => mock.agentDir,
}));

import { DEFAULTS, loadConfig, readEnvConfig, resolveCompactAfterTokens, resolveProjectContextMaxTokens } from "../src/config.js";

function writeJson(path: string, value: unknown) {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value), "utf-8");
}

describe("V3 config", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		root = `${tmpdir()}/om-v3-config-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
		cwd = join(root, "project");
		agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		mock.agentDir = agentDir;
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("uses V3 defaults", () => {
		expect(DEFAULTS).toEqual({
			observeAfterTokens: 10000,
			reflectAfterTokens: 20000,
			compactAfterTokens: 81000,
			compactAfterTokensMode: "calibrated",
			compactAfterTokensRatio: 0.68,
			observationsPoolMaxTokens: 20000,
			observationsPoolTargetTokens: 10000,
			agentMaxTurns: 16,
			agentMaxTokens: 32000,
			compactionCatchUpMaxChunks: 2,
			consolidateWhenIdle: false,
			projectContext: true,
			promotedMemory: true,
			promoteMaxTokens: 1500,
			groundMaxTurns: 60,
			showWorkerNotifications: true,
			passive: false,
			debugLog: false,
			piAutoCompactionEnabled: true,
		});
		expect(loadConfig(cwd, {})).toEqual(DEFAULTS);
	});

	it("merges global, project, and env V3 settings in order", () => {
		writeJson(join(agentDir, "settings.json"), {
			"observational-memory": {
				observeAfterTokens: 10,
				reflectAfterTokens: 20,
				compactAfterTokens: 30,
				observationsPoolMaxTokens: 40,
				observationsPoolTargetTokens: 15,
				agentMaxTurns: 5,
				agentMaxTokens: 8192,
				model: { provider: "anthropic", id: "global", thinking: "medium" },
				showWorkerNotifications: true,
				passive: false,
				debugLog: true,
			},
		});
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				observeAfterTokens: 100,
				model: { provider: "openai", id: "project", thinking: "low" },
				showWorkerNotifications: false,
			},
		});

		expect(loadConfig(cwd, { PI_OBSERVATIONAL_MEMORY_PASSIVE: "true" })).toMatchObject({
			observeAfterTokens: 100,
			reflectAfterTokens: 20,
			compactAfterTokens: 30,
			observationsPoolMaxTokens: 40,
			observationsPoolTargetTokens: 15,
			agentMaxTurns: 5,
			agentMaxTokens: 8192,
			model: { provider: "openai", id: "project", thinking: "low" },
			showWorkerNotifications: false,
			passive: true,
			debugLog: true,
		});
	});

	it("accepts max as a valid model thinking level", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				model: { provider: "anthropic", id: "claude", thinking: "max" },
			},
		});

		expect(loadConfig(cwd, {})).toMatchObject({
			model: { provider: "anthropic", id: "claude", thinking: "max" },
		});
	});

	it("parses a fallback model and ignores invalid fallback values", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				model: { provider: "anthropic", id: "claude-haiku-4-5-20251001", thinking: "low" },
				fallbackModel: { provider: "opencode-go", id: "deepseek-v4.1-flash", thinking: "low" },
			},
		});

		expect(loadConfig(cwd, {})).toMatchObject({
			model: { provider: "anthropic", id: "claude-haiku-4-5-20251001", thinking: "low" },
			fallbackModel: { provider: "opencode-go", id: "deepseek-v4.1-flash", thinking: "low" },
		});

		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				fallbackModel: { provider: "opencode-go", id: "deepseek-v4.1-flash", thinking: "huge" },
			},
		});
		expect(loadConfig(cwd, {})).toMatchObject({
			fallbackModel: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
		});

		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": { fallbackModel: { provider: "", id: "deepseek-v4.1-flash" } },
		});
		expect(loadConfig(cwd, {})).toEqual(DEFAULTS);
	});

	it("parses a reflector model and ignores invalid values", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": { reflectorModel: { provider: "claude-bridge", id: "claude-opus-5-5", thinking: "medium" } },
		});
		expect(loadConfig(cwd, {})).toMatchObject({
			reflectorModel: { provider: "claude-bridge", id: "claude-opus-5-5", thinking: "medium" },
		});

		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": { reflectorModel: { provider: "claude-bridge", id: "" } },
		});
		expect(loadConfig(cwd, {})).toEqual(DEFAULTS);
	});

	it("ignores invalid V3 values", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				observeAfterTokens: -1,
				reflectAfterTokens: 0,
				compactAfterTokens: 1.5,
				observationsPoolMaxTokens: "20000",
				observationsPoolTargetTokens: "10000",
				agentMaxTurns: null,
				model: { provider: "anthropic", id: "", thinking: "huge" },
				showWorkerNotifications: "no",
				passive: "yes",
				debugLog: "true",
				projectContext: "false",
				projectContextMaxTokens: 0,
				promoteMaxTokens: -5,
				groundMaxTurns: 0,
			},
		});

		expect(loadConfig(cwd, {})).toEqual(DEFAULTS);
	});

	it("parses the project context switch and cap", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": { projectContext: false, projectContextMaxTokens: 5000 },
		});

		expect(loadConfig(cwd, {})).toMatchObject({ projectContext: false, projectContextMaxTokens: 5000 });
	});

	it("parses the promotedMemory switch", () => {
		writeJson(join(cwd, ".pi", "settings.json"), { "observational-memory": { promotedMemory: false } });
		expect(loadConfig(cwd, {}).promotedMemory).toBe(false);

		writeJson(join(cwd, ".pi", "settings.json"), { "observational-memory": { promotedMemory: "no" } });
		expect(loadConfig(cwd, {}).promotedMemory).toBe(true);
	});

	it("defaults promoteMaxTokens to 1500 and accepts a positive integer", () => {
		expect(DEFAULTS.promoteMaxTokens).toBe(1500);
		writeJson(join(cwd, ".pi", "settings.json"), { "observational-memory": { promoteMaxTokens: 800 } });

		expect(loadConfig(cwd, {}).promoteMaxTokens).toBe(800);
	});

	it("defaults groundMaxTurns to 60 and accepts a positive integer", () => {
		expect(DEFAULTS.groundMaxTurns).toBe(60);
		writeJson(join(cwd, ".pi", "settings.json"), { "observational-memory": { groundMaxTurns: 25 } });

		expect(loadConfig(cwd, {}).groundMaxTurns).toBe(25);
	});

	describe("resolveProjectContextMaxTokens", () => {
		it("uses 10% of the reflector window with a 20k floor, and 20k when the window is unknown", () => {
			expect(resolveProjectContextMaxTokens(DEFAULTS, 1_000_000)).toBe(100_000);
			expect(resolveProjectContextMaxTokens(DEFAULTS, 128_000)).toBe(20_000);
			expect(resolveProjectContextMaxTokens(DEFAULTS, undefined)).toBe(20_000);
			expect(resolveProjectContextMaxTokens(DEFAULTS, 0)).toBe(20_000);
		});

		it("lets projectContextMaxTokens override the derived cap", () => {
			expect(resolveProjectContextMaxTokens({ ...DEFAULTS, projectContextMaxTokens: 3000 }, 1_000_000)).toBe(3000);
		});
	});

	it("derives observation pool target from the final max when omitted", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				observationsPoolMaxTokens: 40,
			},
		});

		expect(loadConfig(cwd, {})).toMatchObject({
			observationsPoolMaxTokens: 40,
			observationsPoolTargetTokens: 20,
		});
	});

	it("falls back to derived target when explicit target is invalid for the final max", () => {
		writeJson(join(agentDir, "settings.json"), {
			"observational-memory": {
				observationsPoolMaxTokens: 100,
				observationsPoolTargetTokens: 80,
			},
		});
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				observationsPoolMaxTokens: 40,
			},
		});

		expect(loadConfig(cwd, {})).toMatchObject({
			observationsPoolMaxTokens: 40,
			observationsPoolTargetTokens: 20,
		});
	});

	it("ignores old V2 settings without warnings or aliases", () => {
		writeJson(join(cwd, ".pi", "settings.json"), {
			"observational-memory": {
				observationThresholdTokens: 10,
				compactionThresholdTokens: 20,
				reflectionThresholdTokens: 30,
				compactionModel: { provider: "anthropic", id: "old" },
				thinkingLevel: "high",
				observerMaxTurnsPerRun: 2,
				reflectorMaxTurnsPerPass: 3,
				prunerMaxTurnsPerPass: 4,
				compactionMaxToolCalls: 5,
			},
		});

		expect(loadConfig(cwd, {})).toEqual(DEFAULTS);
	});

	it("parses passive env override", () => {
		expect(readEnvConfig({ PI_OBSERVATIONAL_MEMORY_PASSIVE: "on" })).toEqual({ passive: true });
		expect(readEnvConfig({ PI_OBSERVATIONAL_MEMORY_PASSIVE: "0" })).toEqual({ passive: false });
		expect(readEnvConfig({ PI_OBSERVATIONAL_MEMORY_PASSIVE: "maybe" })).toEqual({});
	});

	describe("compactAfterTokens ratio mode", () => {
		it("accepts compactAfterTokensMode and compactAfterTokensRatio", () => {
			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensMode: "ratio",
					compactAfterTokensRatio: 0.5,
				},
			});

			expect(loadConfig(cwd, {})).toMatchObject({
				compactAfterTokensMode: "ratio",
				compactAfterTokensRatio: 0.5,
			});
		});

		it("rejects invalid mode values and falls back to default calibrated", () => {
			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensMode: "auto",
				},
			});

			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensMode: "calibrated" });
		});

		it("rejects ratio outside (0, 1) and falls back to default", () => {
			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensRatio: 0,
				},
			});
			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensRatio: 0.68 });

			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensRatio: 1,
				},
			});
			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensRatio: 0.68 });

			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensRatio: 1.5,
				},
			});
			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensRatio: 0.68 });

			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensRatio: -0.2,
				},
			});
			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensRatio: 0.68 });
		});

		it("rejects non-numeric ratio and falls back to default", () => {
			writeJson(join(cwd, ".pi", "settings.json"), {
				"observational-memory": {
					compactAfterTokensRatio: "0.5",
				},
			});
			expect(loadConfig(cwd, {})).toMatchObject({ compactAfterTokensRatio: 0.68 });
		});
	});

	describe("resolveCompactAfterTokens", () => {
		it("returns the calibrated value in calibrated mode", () => {
			const config = { ...DEFAULTS, compactAfterTokensMode: "calibrated", compactAfterTokens: 81000 } as any;
			expect(resolveCompactAfterTokens(config, 1_000_000)).toBe(81000);
		});

		it("returns calibrated value regardless of context window in calibrated mode", () => {
			const config = { ...DEFAULTS, compactAfterTokensMode: "calibrated", compactAfterTokens: 81000 } as any;
			expect(resolveCompactAfterTokens(config, undefined)).toBe(81000);
			expect(resolveCompactAfterTokens(config, 0)).toBe(81000);
		});

		it("scales by context window in ratio mode", () => {
			const config = { ...DEFAULTS, compactAfterTokensMode: "ratio", compactAfterTokensRatio: 0.5, compactAfterTokens: 81000 } as any;
			expect(resolveCompactAfterTokens(config, 1_000_000)).toBe(500_000);
			expect(resolveCompactAfterTokens(config, 200_000)).toBe(100_000);
		});

		it("floors fractional results to an integer >= 1", () => {
			const config = { ...DEFAULTS, compactAfterTokensMode: "ratio", compactAfterTokensRatio: 0.5, compactAfterTokens: 81000 } as any;
			expect(resolveCompactAfterTokens(config, 3)).toBe(1);
			expect(resolveCompactAfterTokens(config, 1)).toBe(1);
		});

		it("falls back to calibrated value when context window is unavailable in ratio mode", () => {
			const config = { ...DEFAULTS, compactAfterTokensMode: "ratio", compactAfterTokensRatio: 0.5, compactAfterTokens: 81000 } as any;
			expect(resolveCompactAfterTokens(config, undefined)).toBe(81000);
			expect(resolveCompactAfterTokens(config, 0)).toBe(81000);
			expect(resolveCompactAfterTokens(config, -1)).toBe(81000);
		});
	});
	it("reads Pi's compaction.enabled, project over global", () => {
		writeJson(join(agentDir, "settings.json"), { compaction: { enabled: false } });
		expect(loadConfig(cwd, {}).piAutoCompactionEnabled).toBe(false);

		writeJson(join(cwd, ".pi", "settings.json"), { compaction: { enabled: true } });
		expect(loadConfig(cwd, {}).piAutoCompactionEnabled).toBe(true);
	});
});
