#!/usr/bin/env tsx

// Run before `pnpm run publish`. `pnpm publish --recursive` skips every
// package whose current version is already on npm - so a package that
// changed without a version bump silently never ships, and packages that
// depend on it keep pinning its old version (workspace:* becomes an exact
// version at publish time).
//
// Policy: every published package pins the latest version of every other
// roster-lock package. For every public @roster-lock package:
//   - SPECIFIER: an internal dependency not written as "workspace:*" (a
//     range like workspace:^ can keep resolving to an older version).
//   - CHANGED: its current version is on npm, but files that ship have
//     changed in git since it was published (renames, tests, test/lint config
//     and deploy-only files are ignored). Needs a version bump.
//   - STALE: its current version is on npm, but that published copy pins an
//     internal dependency at a version the workspace has moved past - or one
//     that will move when its own pending bump publishes. Needs a republish.
// Packages whose current version isn't on npm yet are fine: publishing them
// picks up current code and current dependency versions. Any finding exits 1.
//
// Usage:
//   npx tsx scripts/check-publish-drift.ts         report
//   npx tsx scripts/check-publish-drift.ts --fix   patch-bump every STALE package,
//                                                  repeating until nothing is stale
//                                                  (CHANGED ones need a human to pick
//                                                  patch or minor, so they're only reported)

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const SCOPE = "@roster-lock/";

type Pkg = { name: string, dir: string, version: string, deps: Record<string, string> };

const FIX = process.argv.includes("--fix");

function git(args: Array<string>): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function workspacePackages(): Array<Pkg> {
  return git(["ls-files", "*package.json"]).split("\n").filter((f) => f && !f.includes("node_modules")).flatMap((file) => {
    const json = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    if(typeof json.name !== "string" || !json.name.startsWith(SCOPE) || json.private) return [];
    return [{ name: json.name, dir: dirname(file), version: json.version, deps: { ...json.dependencies, ...json.peerDependencies } }];
  });
}

function published(name: string, version: string): { time: string, dependencies: Record<string, string> } | null {
  try {
    // "version" is always present, so the output is always keyed by field -
    // with a single field present, npm view prints that field's value bare.
    const out = execFileSync("npm", ["view", `${name}@${version}`, "--json", "version", "time", "dependencies"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if(!out.trim()) return null;
    const json = JSON.parse(out);
    const time = json.time?.[version];
    return time ? { time, dependencies: json.dependencies ?? {} } : null;
  }catch{
    return null;
  }
}

// Files that don't end up in (or affect) the published package.
const NOT_SHIPPED = [
  /(^|\/)tests?\//, /\.(test|spec)\.[cm]?[jt]sx?$/, /(^|\/)tsconfig\.test\.json$/, /(^|\/)vitest\.config\./,
  /(^|\/)eslint\.config\./, /(^|\/)\.gitignore$/, /(^|\/)\.npmignore$/, /(^|\/)Dockerfile$/, /(^|\/)docs\//,
];

// package.json fields that change nothing about what users install.
const IGNORED_PACKAGE_FIELDS = ["version", "devDependencies", "scripts", "repository"];

function packageJsonMatters(path: string, base: string): boolean {
  const strip = (text: string) => {
    const json = JSON.parse(text);
    for(const field of IGNORED_PACKAGE_FIELDS) delete json[field];
    return JSON.stringify(json);
  };
  const current = readFileSync(join(ROOT, path), "utf8");
  // A moved package's old package.json is at its old path - find it by rename.
  const oldPaths = git(["diff", "-M", "--name-status", base, "HEAD"]).split("\n")
    .filter((line) => line.startsWith("R") && line.endsWith("\t" + path))
    .map((line) => line.split("\t")[1]);
  let previous: string | null = null;
  for(const candidate of [path, ...oldPaths]){
    try { previous = git(["show", `${base}:${candidate}`]); break; } catch { /* not at that path */ }
  }
  return previous === null || strip(previous) !== strip(current);
}

function shippedChangesSince(pkg: Pkg, time: string): Array<string> {
  const base = git(["rev-list", "-1", `--before=${time}`, "HEAD"]).trim();
  if(!base) return ["(no commit before the publish time)"];
  // Committed changes since the publish, plus anything uncommitted. Diffed
  // across the whole repo, not just the package folder, so a moved package's
  // files are seen as renames (and pure renames, R100, are dropped).
  const prefix = pkg.dir + "/";
  const committed = git(["diff", "-M", "--name-status", base, "HEAD"]).split("\n")
    .filter((line) => line && !line.startsWith("R100"))
    .map((line) => line.split("\t").at(-1)!)
    .filter((file) => file.startsWith(prefix));
  const uncommitted = git(["status", "--porcelain", "--", pkg.dir]).split("\n").filter(Boolean).map((line) => line.slice(3));
  return Array.from(new Set([...committed, ...uncommitted])).filter((file) => {
    if(NOT_SHIPPED.some((pattern) => pattern.test(file))) return false;
    if(file.endsWith("package.json") && relative(pkg.dir, file) === "package.json") return packageJsonMatters(file, base);
    return true;
  });
}

function patchBump(pkg: Pkg): string {
  const [major, minor, patch] = pkg.version.split(".").map((part) => Number.parseInt(part, 10));
  const next = `${major}.${minor}.${patch + 1}`;
  const file = join(ROOT, pkg.dir, "package.json");
  const text = readFileSync(file, "utf8");
  const old = `"version": "${pkg.version}"`;
  if(!text.includes(old)) throw new Error(`Can't find ${old} in ${file}`);
  writeFileSync(file, text.replace(old, `"version": "${next}"`));
  return next;
}

const packages = workspacePackages().sort((a, b) => a.name.localeCompare(b.name));
const local = new Map(packages.map((pkg) => [pkg.name, pkg.version]));
const publishedInfo = new Map(packages.map((pkg) => [pkg.name, published(pkg.name, pkg.version)]));
let problems = 0;

for(const pkg of packages){
  for(const [dep, spec] of Object.entries(pkg.deps)){
    if(dep.startsWith(SCOPE) && spec !== "workspace:*"){
      problems++;
      console.log(`  SPECIFIER ${pkg.name} depends on ${dep} as "${spec}" - use "workspace:*"`);
    }
  }
}

for(const pkg of packages){
  const info = publishedInfo.get(pkg.name);
  if(!info) continue;
  const changed = shippedChangesSince(pkg, info.time);
  if(changed.length){
    problems++;
    console.log(`  CHANGED   ${pkg.name}@${pkg.version} - published ${info.time}, needs a version bump:`);
    for(const file of changed.slice(0, 10)) console.log(`              ${file}`);
    if(changed.length > 10) console.log(`              ... and ${changed.length - 10} more`);
  }
}

// Stale pins cascade: republishing a package changes its version, which
// makes every published package pinning it stale too - so repeat until
// nothing changes (with --fix applying each bump as it goes).
for(let round = 1, moved = true; moved; round++){
  moved = false;
  for(const pkg of packages){
    const info = publishedInfo.get(pkg.name);
    if(!info) continue;
    const stale = Object.entries(info.dependencies)
      .filter(([dep, pinned]) => dep.startsWith(SCOPE) && local.has(dep) && pinned !== local.get(dep))
      .map(([dep, pinned]) => `${dep}@${pinned} -> ${local.get(dep)}`);
    if(!stale.length) continue;
    if(FIX){
      const next = patchBump(pkg);
      console.log(`  bumped    ${pkg.name} ${pkg.version} -> ${next} (pinned ${stale.join(", ")})`);
      pkg.version = next;
      local.set(pkg.name, next);
      publishedInfo.set(pkg.name, null);
      moved = true;
    } else {
      problems++;
      console.log(`  STALE     ${pkg.name}@${pkg.version} pins ${stale.join(", ")}`);
      publishedInfo.set(pkg.name, null);
    }
  }
}

for(const pkg of packages){
  if(!publishedInfo.get(pkg.name) && !published(pkg.name, pkg.version)) console.log(`  new       ${pkg.name}@${pkg.version} - will publish`);
}

console.log(problems
  ? `\n${problems} problem(s) - fix them before publishing${FIX ? "" : " (--fix patch-bumps STALE packages)"}.`
  : "\nEvery package is publishable and every published package pins the latest of the others.");
process.exitCode = problems ? 1 : 0;
