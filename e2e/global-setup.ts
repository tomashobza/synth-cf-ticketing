import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { setupDev } from "../scripts/setup-dev.ts";

// note: kept apart from `pnpm dev` (8703) so e2e can run while a dev session is open
export const E2E_PORT = 8790;
const root = path.resolve(import.meta.dirname, "..");
export const PERSIST_DIR = ".wrangler/e2e-state";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
    persistDir: string;
  }
}

let server: ChildProcess | undefined;
const output: string[] = [];

async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server?.exitCode !== null && server?.exitCode !== undefined) break;
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // server not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not become healthy:\n${output.join("").slice(-5000)}`);
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  rmSync(path.join(root, PERSIST_DIR), { recursive: true, force: true });
  setupDev(PERSIST_DIR);
  execFileSync("pnpm", ["--filter", "@cf-ticketing/web", "exec", "vite", "build"], {
    cwd: root,
    stdio: "ignore",
  });

  server = spawn(
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "-c",
      "apps/web/wrangler.jsonc",
      "-c",
      "apps/api/wrangler.jsonc",
      "-c",
      "apps/notifications/wrangler.jsonc",
      "--persist-to",
      PERSIST_DIR,
      "--port",
      String(E2E_PORT),
      "--inspector-port",
      String(E2E_PORT + 1),
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      env: { ...process.env, CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  server.stdout?.on("data", (d: Buffer) => output.push(d.toString()));
  server.stderr?.on("data", (d: Buffer) => output.push(d.toString()));

  const baseUrl = `http://localhost:${E2E_PORT}`;
  await waitForHealth(`${baseUrl}/api/health`, 90_000);
  project.provide("baseUrl", baseUrl);
  project.provide("persistDir", PERSIST_DIR);

  return async () => {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
  };
}
