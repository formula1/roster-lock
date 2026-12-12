import { describe, it, expect } from 'vitest';
import { resolveScriptPath, canonicalScriptPath, createRequireScript, parseScriptConfigs } from '../src/run-untrusted/globals/require-script';

const LUA = { extensions: ['.lua'], directoryFile: ['init.lua'] };

function dictionary(keys: Array<string>){
  return Object.fromEntries(keys.map((key) => [key, { content: `-- ${key}` }]));
}

describe('resolveScriptPath', () => {
  const scripts = dictionary([
    'main.lua', 'lib/limits.lua', 'lib/deep/helper.lua', 'shared/init.lua', 'data/values.json',
  ]);
  const resolve = (from: string, target: string) => resolveScriptPath(scripts, LUA, from, target);

  it('resolves relative to the requiring script, never the process working directory', () => {
    expect(resolve('main.lua', 'lib/limits.lua')).toBe('lib/limits.lua');
    expect(resolve('main.lua', './lib/limits.lua')).toBe('lib/limits.lua');
    expect(resolve('lib/limits.lua', 'deep/helper.lua')).toBe('lib/deep/helper.lua');
    expect(resolve('lib/deep/helper.lua', '../limits.lua')).toBe('lib/limits.lua');
    expect(resolve('lib/deep/helper.lua', '../../data/values.json')).toBe('data/values.json');
  });

  it('treats a leading "/" as the dictionary root', () => {
    expect(resolve('lib/deep/helper.lua', '/main.lua')).toBe('main.lua');
  });

  it('adds the runner\'s extensions and directory files', () => {
    expect(resolve('main.lua', 'lib/limits')).toBe('lib/limits.lua');
    expect(resolve('main.lua', 'shared')).toBe('shared/init.lua');
  });

  it('refuses to climb above the dictionary root', () => {
    expect(() => resolve('main.lua', '../main.lua')).toThrow(/climbs above the script root/);
    expect(() => resolve('lib/limits.lua', '../../main.lua')).toThrow(/climbs above the script root/);
  });

  it('throws when nothing matches', () => {
    expect(() => resolve('main.lua', 'missing.lua')).toThrow('Cannot import "missing.lua" from "main.lua": Script Not Found');
    expect(() => resolve('main.lua', '')).toThrow(/Empty path/);
  });

  it('matches keys written with a leading "/", "./" or backslashes', () => {
    const legacy = dictionary(['/main.lua', './lib/a.lua', 'lib\\b.lua']);
    expect(resolveScriptPath(legacy, LUA, '/main.lua', 'lib/a.lua')).toBe('lib/a.lua');
    expect(resolveScriptPath(legacy, LUA, 'lib/a.lua', './b.lua')).toBe('lib/b.lua');
    expect(resolveScriptPath(legacy, LUA, 'lib/a.lua', '../main.lua')).toBe('main.lua');
  });
});

describe('canonicalScriptPath', () => {
  it('drops leading "/" and "./" and converts backslashes', () => {
    expect(canonicalScriptPath('/a/b.lua')).toBe('a/b.lua');
    expect(canonicalScriptPath('././a.lua')).toBe('a.lua');
    expect(canonicalScriptPath('a\\b.lua')).toBe('a/b.lua');
  });
});

describe('createRequireScript', () => {
  const json = { name: 'json', extensions: ['.json'], runConfig: async (text: string) => JSON.parse(text) };

  it('returns script source for the runner\'s own language and parsed values for configs', async () => {
    const scripts = { 'main.lua': { content: 'x' }, 'lib/a.lua': { content: 'return 1' }, 'data.json': { content: '{"v": 2}' } };
    const requireScript = createRequireScript(scripts, LUA, await parseScriptConfigs(scripts, LUA, [json]));
    expect(requireScript('lib/a', 'main.lua')).toEqual({ type: 'script', path: 'lib/a.lua', content: 'return 1' });
    expect(requireScript('data.json', 'main.lua')).toEqual({ type: 'config', path: 'data.json', value: { v: 2 } });
  });

  it('reports a config that failed to parse only when it is required', async () => {
    const scripts = { 'main.lua': { content: 'x' }, 'broken.json': { content: '{ nope' } };
    const requireScript = createRequireScript(scripts, LUA, await parseScriptConfigs(scripts, LUA, [json]));
    expect(() => requireScript('broken.json', 'main.lua')).toThrow(/Cannot import "broken.json"/);
  });

  it('rejects a file no runner or config plugin handles', async () => {
    const scripts = { 'main.lua': { content: 'x' }, 'notes.txt': { content: 'hi' } };
    const requireScript = createRequireScript(scripts, LUA, await parseScriptConfigs(scripts, LUA, [json]));
    expect(() => requireScript('notes.txt', 'main.lua')).toThrow(/Unsupported extension ".txt"/);
  });
});
