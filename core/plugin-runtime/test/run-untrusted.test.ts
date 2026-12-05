import { describe, it, expect, afterEach } from 'vitest';
import type { RosterLockV1Config, ScriptStarter } from '@roster-lock/types';

import { runUntrustedScript } from '../src/run-untrusted';
import { createFixturePluginDir } from './helpers/plugin-dir';

// One of each plugin kind, exercised through the real plugin-management +
// run-untrusted orchestration code (extension routing, module resolution,
// globals wiring) rather than calling a single plugin's runner directly.
const UNTRUSTED_PLUGINS = [
  '@roster-lock/untrusted-ts',
  '@roster-lock/untrusted-lua',
  '@roster-lock/untrusted-config-json',
];

function makeConfig(
  scriptDictionary: RosterLockV1Config['selection']['scriptDictionary']
): RosterLockV1Config {
  return {
    configIdentity: { namespace: 'roster-lock', purpose: 'lock', version: 1 },
    author: 'test',
    title: 'Test Config',
    version: '1.0.0',
    engine: {
      name: 'test-engine',
      version: '1.0.0',
      pieceDefinitions: {
        character: { selectionStrategy: 'personal', requires: [], pathVariables: [], assets: [] },
      },
    },
    rosters: {},
    selection: { piece: {}, globalValidation: [], scriptDictionary },
    pieceMeta: {},
  };
}

const basicPurpose = {
  type: 'piece-user-validation' as const,
  pieceType: 'character',
  userId: 'user1',
  input: [],
};

describe('runUntrustedScript', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('runs a ts entry script that dynamically imports a real json config plugin module', async () => {
    const fixture = await createFixturePluginDir(UNTRUSTED_PLUGINS);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({
        '/main.ts': {
          content: `
            async function main() {
              const data = await import("./data.json");
              return data.default.value;
            }
          `,
        },
        '/data.json': { content: `{ "value": 42 }` },
      }),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: '/main.ts', method: 'main' },
    };

    const result = await runUntrustedScript(fixture.pluginDir, scriptStarter);
    expect(result).toBe(42);
  });

  // Real locks store relative keys (the editor CLI writes paths relative to
  // the folder you add), which require/import couldn't resolve before.
  it('resolves nested ts imports between relative dictionary keys', async () => {
    const fixture = await createFixturePluginDir(UNTRUSTED_PLUGINS);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({
        'main.ts': {
          content: `
            async function main() {
              const { total } = await import("./lib/helper.ts");
              return total;
            }
          `,
        },
        'lib/helper.ts': {
          content: `
            import values from "../data/values.json";
            export const total: number = values.base + 1;
          `,
        },
        'data/values.json': { content: `{ "base": 41 }` },
      }),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: 'main.ts', method: 'main' },
    };

    expect(await runUntrustedScript(fixture.pluginDir, scriptStarter)).toBe(42);
  });

  it('resolves nested lua requires between relative dictionary keys', async () => {
    const fixture = await createFixturePluginDir(UNTRUSTED_PLUGINS);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({
        'main.lua': { content: `local limits = require("lib/limits") function main() return limits.max end` },
        'lib/limits.lua': { content: `local values = require("../data/values.json") return { max = values.base + 1 }` },
        'data/values.json': { content: `{ "base": 41 }` },
      }),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: 'main.lua', method: 'main' },
    };

    expect(await runUntrustedScript(fixture.pluginDir, scriptStarter)).toBe(42);
  });

  it('fails a lua script cleanly when its require doesn\'t resolve', async () => {
    const fixture = await createFixturePluginDir(UNTRUSTED_PLUGINS);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({ 'main.lua': { content: `local m = require("missing") function main() return 1 end` } }),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: 'main.lua', method: 'main' },
    };

    await expect(runUntrustedScript(fixture.pluginDir, scriptStarter)).rejects.toThrow();
  });

  it('throws when the entry script is missing from the script dictionary', async () => {
    const fixture = await createFixturePluginDir(UNTRUSTED_PLUGINS);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({}),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: '/missing.ts', method: 'main' },
    };

    await expect(runUntrustedScript(fixture.pluginDir, scriptStarter))
      .rejects.toThrow('Missing entry script');
  });

  it('throws when no installed untrusted-script plugin handles the entry extension', async () => {
    // Only the json config plugin is installed - no plugin can run a ".ts" entry script.
    const fixture = await createFixturePluginDir([
      '@roster-lock/untrusted-config-json',
    ]);
    cleanups.push(fixture.cleanup);

    const scriptStarter: ScriptStarter = {
      config: makeConfig({ '/main.ts': { content: 'async function main() { return 1; }' } }),
      randomSeeds: [],
      purpose: basicPurpose,
      entryScript: { src: '/main.ts', method: 'main' },
    };

    await expect(runUntrustedScript(fixture.pluginDir, scriptStarter))
      .rejects.toThrow('Cannot run script of type');
  });
});
