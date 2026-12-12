import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runMachineConformanceSuite } from "../src/index.js";

// Runs the suite against the TS implementation through its own adapter
// process. The answers are compared with the same TS code in-process, so this
// mostly proves the suite and the adapter wiring work - the real target is
// other implementations (native/full's Rust adapter).
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

runMachineConformanceSuite({
  command: process.execPath,
  args: ["--import", "tsx", join(PACKAGE_DIR, "src/ts-adapter.ts")],
  cwd: PACKAGE_DIR,
}, { describe, it, expect, beforeAll, afterAll });
