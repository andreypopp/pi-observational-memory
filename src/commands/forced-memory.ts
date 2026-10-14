import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runReflectPass } from "../hooks/compaction-hook.js";
import { refreshProjectContextFromCommand } from "../hooks/project-context.js";
import type { ReflectRequest } from "../reflect-report.js";
import { compactionBusy, type Runtime } from "../runtime.js";
import { commandNotify, type Notify } from "./notify.js";

/** A command's arguments as the pass's instruction: trimmed, undefined when blank. */
export function parseInstruction(args: string | undefined): string | undefined {
	return args?.trim() || undefined;
}

/** Pi rejects these requests before it runs the compaction hook. */
export function isNothingToCompact(error: Error): boolean {
	return error.message.startsWith("Nothing to compact") || error.message === "Already compacted";
}

export async function runForcedMemoryCommand(
	pi: ExtensionAPI,
	runtime: Runtime,
	ctx: ExtensionCommandContext,
	args: string | undefined,
	options: {
		command: "om:reflect" | "om:ground";
		waitingMessage: string;
		cancelledMessage: string;
		prepare: (notify: Notify, instruction: string | undefined) => {
			request: ReflectRequest;
			start: () => void;
			report: () => void;
			progress?: { useSpinner: () => void; stop: () => void };
		};
	},
): Promise<void> {
	runtime.ensureConfig(ctx.cwd);
	const notify = commandNotify(ctx);
	// Pi's compact() aborts a running turn first.
	if (!ctx.isIdle()) {
		notify(`Observational memory: wait until the agent finishes its turn, then run /${options.command} again`, "warning");
		return;
	}
	if (compactionBusy(runtime)) {
		notify(`Observational memory: a compaction is already running; try /${options.command} again when it finishes`, "warning");
		return;
	}

	const instruction = parseInstruction(args);

	// Keep automatic compaction quiet until this command's compaction ends.
	runtime.compactInFlight = true;
	if (runtime.consolidationPromise) {
		notify(options.waitingMessage, "info");
		await runtime.consolidationPromise.catch(() => undefined);
	}
	refreshProjectContextFromCommand(runtime, ctx);
	const { request, start, report, progress } = options.prepare(notify, instruction);
	runtime.reflectRequest = request;
	const finish = () => {
		progress?.stop();
		if (runtime.reflectRequest === request) runtime.reflectRequest = undefined;
		runtime.compactInFlight = false;
	};
	start();

	// Do not await compact(): its hook supplies the pass's cut boundary.
	ctx.compact({
		onComplete: () => {
			finish();
			report();
		},
		onError: async (error: Error) => {
			if (!request.report.started && isNothingToCompact(error)) {
				// With no cut, run the pass directly and keep the compaction lock.
				if (runtime.reflectRequest === request) runtime.reflectRequest = undefined;
				progress?.useSpinner();
				// Reflect reports with the lock held; ground stops its widget before it reports.
				try {
					request.report.uncompacted = true;
					await runReflectPass(pi, runtime, ctx, request);
					if (!progress && !runtime.shutdownController.signal.aborted) report();
				} catch (passError) {
					if (progress) finish();
					if (runtime.shutdownController.signal.aborted) return;
					const message = passError instanceof Error ? passError.message : String(passError);
					notify(`Observational memory: /${options.command} failed: ${message}`, "error");
					return;
				} finally {
					if (!progress) finish();
				}
				if (progress) {
					finish();
					if (!runtime.shutdownController.signal.aborted) report();
				}
				return;
			}
			finish();
			if (error.message === "Compaction cancelled") {
				notify(options.cancelledMessage, "warning");
				return;
			}
			notify(`Observational memory: /${options.command} failed: ${error.message}`, "error");
		},
	});
}
