import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compact, convertToLlm, getAgentDir, SettingsManager, stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const statusKey = "compact-checkpoints";
const handoffWindows = new Map([
	["codex-pool/gpt-6.2-sol", 1_050_000],
	["cliproxy/gemini-3.8-flash-high", 1_000_000],
	["tuoke/gpt-6.1-sol", 1_000_000],
	["tuoke/gpt-6-sol", 1_000_000],
	["xingchiapi/gpt-6.1-sol", 1_000_000],
]);

function handoffReserve(model: ExtensionContext["model"], settings: SettingsManager) {
	// claude-cli models hand off at whatever threshold the user set for that model.
	if (model?.provider === "claude-cli") {
		const reserve = settings.getCompactionReserveTokens(model);
		return reserve === settings.getCompactionReserveTokens() ? undefined : reserve;
	}
	if (model && handoffWindows.get(`${model.provider}/${model.id}`) === model.contextWindow) {
		return model.contextWindow * 7 / 10;
	}
}

function warn(ctx: ExtensionContext, message: string, error: unknown) {
	const warning = `${message}: ${error instanceof Error ? error.message : String(error)}`;
	if (ctx.hasUI) ctx.ui.notify(warning, "warning");
	else console.error(warning);
}

export default function (pi: ExtensionAPI) {
	let pendingHandoff: { sessionId: string; entryId: string; dispatched: boolean } | undefined;
	let transition: { messages: ReturnType<typeof convertToLlm>; receivedInput: boolean } | undefined;
	let settings: SettingsManager | undefined;
	let dockAvailable = false;
	let lastCtx: ExtensionContext | undefined;
	let unsubscribeDock: (() => void) | undefined;
	let unsubscribeSnapshot: (() => void) | undefined;
	function subscribeDock() {
		unsubscribeDock?.();
		unsubscribeSnapshot?.();
		unsubscribeDock = pi.events?.on("pi-pulse:telemetry-dock:v1", (event: unknown) => {
			if (!event || typeof event !== "object" || !("available" in event) || typeof event.available !== "boolean" || event.available === dockAvailable) return;
			dockAvailable = event.available;
			if (lastCtx) updateStatus(lastCtx);
		});
		unsubscribeSnapshot = pi.events?.on("pi-pulse:telemetry-request:v1", () => { if (lastCtx) updateStatus(lastCtx); });
	}
	subscribeDock();

	const getSettings = (ctx: ExtensionContext) => settings ??= SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });

	function updateStatus(ctx: ExtensionContext) {
		if (ctx.mode !== "tui") return;
		lastCtx = ctx;
		const scope = `${ctx.sessionManager?.getSessionId?.() ?? ""}:${ctx.model?.provider ?? ""}/${ctx.model?.id ?? ""}`;
		const reserve = handoffReserve(ctx.model, getSettings(ctx));
		const usage = reserve !== undefined && getSettings(ctx).getCompactionReserveTokens(ctx.model) === reserve ? ctx.getContextUsage() : undefined;
		if (!usage || reserve === undefined) {
			pi.events?.emit("pi-pulse:telemetry:v1", { kind: "compact", scope, data: null });
			ctx.ui.setStatus(statusKey, undefined);
			return;
		}
		const limit = usage.contextWindow - reserve;
		pi.events?.emit("pi-pulse:telemetry:v1", { kind: "compact", scope, data: { tokens: usage.tokens, limit, contextWindow: usage.contextWindow } });
		if (dockAvailable) { ctx.ui.setStatus(statusKey, undefined); return; }
		const threshold = Number(((limit / usage.contextWindow) * 100).toFixed(1));
		const remaining = usage.tokens === null
			? "usage unknown"
			: usage.tokens > limit
				? "over threshold"
				: `~${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(limit - usage.tokens + 1).replace("K", "k")} left`;
		const { theme } = ctx.ui;
		const detailColor = usage.tokens === null ? "dim" : usage.tokens > limit ? "warning" : "muted";
		ctx.ui.setStatus(statusKey, `${theme.fg("dim", "○")} ${theme.fg("accent", "\u{f0628}")} ${theme.fg("muted", "compact: ")}${theme.fg("accent", `@${threshold}%`)}${theme.fg("dim", " · ")}${theme.fg(detailColor, remaining)}`);
	}

	pi.on("session_start", (_event, ctx) => {
		pendingHandoff = undefined;
		subscribeDock();
		settings = undefined;
		updateStatus(ctx);
	});
	pi.on("model_select", (_event, ctx) => updateStatus(ctx));
	pi.on("session_tree", (_event, ctx) => updateStatus(ctx));
	pi.on("turn_end", (_event, ctx) => updateStatus(ctx));

	pi.on("session_shutdown", (_event, ctx) => {
		if (transition) transition.messages = convertToLlm(ctx.sessionManager.buildSessionProjection().messages);
		transition = undefined;
		pendingHandoff = undefined;
		unsubscribeDock?.();
		unsubscribeSnapshot?.();
		lastCtx = undefined;
		pi.events?.emit("pi-pulse:telemetry:v1", { kind: "compact", scope: "", data: null });
		if (ctx.mode === "tui") ctx.ui.setStatus(statusKey, undefined);
	});

	pi.on("input", (event) => {
		if (!transition) return;
		transition.receivedInput = true;
		pi.sendMessage({ customType: "handoff-input", content: [{ type: "text", text: event.text }, ...(event.images ?? [])], display: true });
		return { action: "handled" };
	});

	pi.registerCommand("capsule-resume-handoff", {
		description: "Continue a saved automatic handoff in a new session",
		handler: async (args, ctx) => {
			const pending = pendingHandoff;
			if (!pending || args !== pending.entryId) return;
			await ctx.waitForIdle();
			if (pendingHandoff !== pending) return;
			pendingHandoff = undefined;
			if (ctx.sessionManager.getSessionId() !== pending.sessionId || ctx.hasPendingMessages() ||
				ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").at(-1)?.id !== pending.entryId) return;
			const parentSession = ctx.sessionManager.getSessionFile();
			if (!parentSession) return;
			const handoff = { messages: convertToLlm(ctx.sessionManager.buildSessionProjection().messages), receivedInput: false };
			transition = handoff;
			try {
				const result = await ctx.newSession({
					parentSession,
					setup: async (sm) => { for (const message of handoff.messages) sm.appendMessage(message); },
					withSession: async (replacement) => {
						await replacement.sendUserMessage("Continue the task from the previous session using the handoff and recent messages above. Preserve all user constraints and permissions. Check the latest state before acting. If the task is complete or requires user input, report that instead of repeating work.");
					},
				});
				if (result.cancelled) {
					transition = undefined;
					warn(ctx, "New handoff session cancelled", "The checkpoint remains saved");
					if (handoff.receivedInput) pi.sendUserMessage("Process the latest user input above.");
				}
			} catch (error) {
				// Session replacement can finish before continuation fails. The old ctx may be stale.
				console.error("Handoff session transition failed:", error);
			} finally {
				transition = undefined;
			}
		},
	});

	pi.on("agent_settled", (event, ctx) => {
		if (event.aborted || ctx.sessionManager.getSessionId() !== pendingHandoff?.sessionId) {
			pendingHandoff = undefined;
			return;
		}
		if (!pendingHandoff || pendingHandoff.dispatched) return;
		pendingHandoff.dispatched = true;
		pi.sendUserMessage(`/capsule-resume-handoff ${pendingHandoff.entryId}`, { expandPromptTemplates: true });
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const { model } = ctx;
		const { preparation, signal } = event;
		if (!model || preparation.settings.reserveTokens !== handoffReserve(model, getSettings(ctx))) return;
		try {
			const skillPath = pi.getCommands().find((command) => command.source === "skill" && command.name === "skill:handoff")?.sourceInfo.path
				?? join(getAgentDir(), "skills/handoff/SKILL.md");
			const skill = stripFrontmatter(await readFile(skillPath, { encoding: "utf8", signal })).trim();
			if (!skill) throw new Error("The handoff skill is empty");
			const focus = [skill, event.customInstructions,
				"Return only the Markdown handoff. Pi saves the file. Preserve the current task, decisions, next steps, and any work in progress. Redact sensitive values and paths, including those in the previous summary.",
			].filter(Boolean).join("\n\n");
			const handoffPreparation = {
				...preparation,
				isSplitTurn: false,
				messagesToSummarize: [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages],
				turnPrefixMessages: [],
				fileOps: { read: new Set<string>(), written: new Set<string>(), edited: new Set<string>() },
			};
			const result = await compact(handoffPreparation, model, undefined, undefined, focus, signal, ctx.thinkingLevel,
				(m, context, options) => ctx.modelRegistry.streamSimple(m, context, options), undefined, getSettings(ctx).getRetrySettings());
			signal.throwIfAborted();
			if (!result.summary.trim()) throw new Error("The handoff summary is empty");
			return { compaction: { ...result, details: { handoff: true } } };
		} catch (error) {
			if (!signal.aborted) warn(ctx, "Handoff unavailable; using Pi compaction without a handoff file", error);
		}
	});

	pi.on("session_compact", async (event, ctx) => {
		const entry = ctx.sessionManager.getBranch().filter((item) => item.type === "compaction").at(-1) ?? event.compactionEntry;
		const handoff = entry.details as { handoff?: boolean } | undefined;
		if (event.fromExtension && handoff?.handoff === true && ctx.sessionManager.getSessionFile()) {
			const sessionId = ctx.sessionManager.getSessionId();
			try {
				if (![sessionId, entry.id].every((id) => /^[a-z0-9_-]+$/i.test(id))) throw new Error("Invalid checkpoint ID");
				const dir = join(getAgentDir(), "compact-checkpoints", sessionId);
				await mkdir(dir, { recursive: true, mode: 0o700 });
				const markdown = `# Pi handoff\n\n${entry.timestamp} · ${event.reason} · ${entry.tokensBefore} tokens before compact\n\n${entry.summary}\n`;
				await writeFile(join(dir, `${entry.id}.md`), markdown, { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
					if (error.code !== "EEXIST") throw error;
				});
				if ((ctx.mode === "tui" || ctx.mode === "rpc") && (event.reason === "threshold" || event.reason === "overflow")) {
					pendingHandoff = { sessionId, entryId: entry.id, dispatched: false };
				}
			} catch (error) {
				warn(ctx, "Handoff file not saved", error);
			}
		}
		updateStatus(ctx);
	});
}
