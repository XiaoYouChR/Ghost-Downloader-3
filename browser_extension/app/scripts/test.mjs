import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

import {build as esbuild} from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..");
const testsDir = path.resolve(appRoot, "tests");

const entries = (await readdir(testsDir))
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => path.resolve(testsDir, name));

if (entries.length === 0) {
  console.log("No test files found.");
  process.exit(0);
}

const outDir = await mkdtemp(path.join(tmpdir(), "gd4b-tests-"));
try {
  await esbuild({
    entryPoints: entries,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outdir: outDir,
    outExtension: { ".js": ".mjs" },
  });

  const builtFiles = (await readdir(outDir))
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => path.join(outDir, name));

  const result = spawnSync(process.execPath, ["--test", ...builtFiles], {
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
