import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../runtime.js";
import { emptyReflectReport, instructionLine, renderReflectReport, type ReflectRequest } from "../reflect-report.js";
import { runForcedMemoryCommand } from "./forced-memory.js";

export { isNothingToCompact, parseInstruction } from "./forced-memory.js";

export function registerReflectCommand(pi: ExtensionAPI, runtime: Runtime): void {
	pi.registerCommand("om:reflect", {
		description: "Run all memory workers now, then compact with a full memory fold when there is something to compact; optional text is an instruction for the pass",
		handler: async (args, ctx: ExtensionCommandContext) => {
			await runForcedMemoryCommand(pi, runtime, ctx, args, {
				command: "om:reflect",
				waitingMessage: "Observational memory: waiting for running memory workers before reflecting",
				cancelledMessage: "Observational memory: /om:reflect compaction was cancelled",
				prepare: (notify, instruction) => {
					const request: ReflectRequest = { report: emptyReflectReport(), ...(instruction ? { instruction } : {}) };
					return {
						request,
						start: () => notify(["Observational memory: reflecting — running memory workers, then compacting", ...instructionLine(instruction)].join("\n"), "info"),
						report: () => notify(renderReflectReport(request.report, instruction), "info"),
					};
				},
			});
		},
	});
}
