import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Periodically check and auto-update pi extensions in the background.
// Set PI_AUTO_UPDATE_EXTENSIONS=0 to disable.
// Set PI_AUTO_UPDATE_INTERVAL_MS to override the interval (default: 6 hours).
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 15 * 1000;

const run = promisify(execFile);

/** Checkout directory Pi uses for an unpinned git source, e.g. git:github.com/o/r -> <agent>/git/github.com/o/r. */
function gitCheckout(source: string, agentDir: string): string | undefined {
  const spec = source.replace(/^git:/, "").replace(/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?/, "").replace(/^[^@/]+@([^:]+):/, "$1/");
  if (spec === source && !/^(?:https?|ssh|git):/.test(source)) return undefined;
  const path = spec.replace(/\.git$/, "");
  return path.includes("@") ? undefined : join(agentDir, "git", ...path.split("/"));
}

/** True when `git reset --hard` plus `git clean -fdx` would lose work: changes, untracked files, or commits not on upstream. */
async function hasLocalWork(dir: string): Promise<boolean> {
  if (!existsSync(join(dir, ".git"))) return false;
  try {
    const status = await run("git", ["status", "--porcelain"], { cwd: dir });
    // Pi installs package dependencies into node_modules itself; an untracked one is not user work.
    if (status.stdout.split("\n").some(line => line && !/^\?\? node_modules\//.test(line))) return true;
    const ahead = await run("git", ["rev-list", "--count", "@{upstream}..HEAD"], { cwd: dir });
    return ahead.stdout.trim() !== "0";
  } catch {
    // No upstream or a detached HEAD: Pi would still reset it, so treat it as work.
    return true;
  }
}

export async function updateExtensions(agentDir = getAgentDir()): Promise<string> {
  let packages: unknown[] = [];
  try {
    const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    if (Array.isArray(settings.packages)) packages = settings.packages;
  } catch {}
  const sources = packages
    .map(pkg => (typeof pkg === "string" ? pkg : (pkg as { source?: unknown } | null)?.source))
    .filter((source): source is string => typeof source === "string");
  const kept: string[] = [];
  for (const source of sources) {
    const dir = gitCheckout(source, agentDir);
    if (!dir || !(await hasLocalWork(dir))) kept.push(source);
  }
  if (kept.length === sources.length) return (await run("pi", ["update", "--extensions"])).stdout;
  // ponytail: with a protected checkout, only user packages are updated one by one; project packages wait for a manual update.
  let output = "";
  for (const source of kept) {
    try {
      output += (await run("pi", ["update", source])).stdout;
    } catch {}
  }
  return output;
}

export default function autoUpdateCheckExtension(pi: ExtensionAPI) {
  let intervalTimer: ReturnType<typeof setInterval> | undefined;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;

  const runUpdate = () => {
    if (process.env.PI_AUTO_UPDATE_EXTENSIONS === "0") return;
    updateExtensions().then(
      stdout => {
        if (stdout.includes("Updated")) console.log(`[auto-update] ${stdout.trim()}`);
      },
      () => {},
    );
  };

  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup" && event.reason !== "new") return;
    if (ctx.mode !== "tui") return;

    const intervalMs = Number(process.env.PI_AUTO_UPDATE_INTERVAL_MS) || DEFAULT_INTERVAL_MS;

    if (!initialTimer && !intervalTimer) {
      initialTimer = setTimeout(() => {
        initialTimer = undefined;
        runUpdate();
        intervalTimer = setInterval(runUpdate, intervalMs);
      }, INITIAL_DELAY_MS);
    }
  });

  pi.on("session_shutdown", () => {
    if (initialTimer) clearTimeout(initialTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    initialTimer = undefined;
    intervalTimer = undefined;
  });
}
