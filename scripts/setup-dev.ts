/**
 * Prepares a local dev environment: copies `.dev.vars.example` files where no
 * `.dev.vars` exists yet and applies D1 migrations to the shared local state.
 *
 * Usage: node scripts/setup-dev.ts [--persist-to .wrangler/state]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");

export function setupDev(persistTo: string): void {
  for (const app of ["api", "notifications"]) {
    const target = path.join(root, "apps", app, ".dev.vars");
    if (!existsSync(target)) {
      copyFileSync(`${target}.example`, target);
      console.log(`created apps/${app}/.dev.vars from the example`);
    }
  }
  const migrations: [string, string][] = [
    ["ticketing-db", "apps/api/wrangler.jsonc"],
    ["notifications-db", "apps/notifications/wrangler.jsonc"],
  ];
  for (const [db, config] of migrations) {
    execFileSync(
      "pnpm",
      [
        "exec",
        "wrangler",
        "d1",
        "migrations",
        "apply",
        db,
        "--local",
        "-c",
        config,
        "--persist-to",
        persistTo,
      ],
      { cwd: root, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, CI: "1" } },
    );
    console.log(`applied ${db} migrations to ${persistTo}`);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { "persist-to": { type: "string", default: ".wrangler/state" } },
  });
  setupDev(values["persist-to"]);
}
