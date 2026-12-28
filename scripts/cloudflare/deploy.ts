import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { preserveSettings } from "./bindings";

const file = ".cloudflare/output/v1/workers/default/worker.config.json";

async function deploy() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!account || !token) {
    console.error("Cloudflare Builds must supply CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
    process.exitCode = 1;
    return;
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/scripts/querypilot-ai/bindings`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    console.error("Cannot read Worker binding metadata. HTTP", response.status);
    process.exitCode = 1;
    return;
  }
  const { result } = await response.json() as { result: unknown };
  const original = await readFile(file, "utf8");
  const config = preserveSettings(JSON.parse(original), result);
  console.log("Verified Worker bindings. Deploying with Cloudflare conflict checks enabled.");
  try {
    await writeFile(file, JSON.stringify(config));
    // cf prints plaintext bindings and configuration diffs. Only forward
    // deployment metadata, never raw API responses or dashboard values.
    const run = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "deploy", "--prebuilt"], {
      encoding: "utf8", env: { ...process.env, NO_COLOR: "1" },
    });
    if (run.status !== 0) {
      const errors = run.stderr + run.stdout;
      const reason = /conflicts|remote configuration/i.test(errors)
        ? "Cloudflare detected conflicting changes. Review the Worker settings."
        : "Cloudflare did not confirm deployment. Check account permissions, bindings and build output.";
      const code = errors.match(/(?:code[:=" ]+)(\d{4,6})\b/i)?.[1];
      console.error(reason, code ?? "");
      process.exitCode = 1;
      return;
    }
    const version = run.stdout.match(/Version ID:\s*([0-9a-f-]{36})/i)?.[1];
    console.log("Worker deployed successfully.", version ?? "");
  } finally {
    await writeFile(file, original);
  }
}

deploy().catch(() => {
  console.error("Could not verify Worker settings. Check the Cloudflare Builds token, account and runtime bindings.");
  process.exitCode = 1;
});
