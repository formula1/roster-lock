
import { UntrustedScript } from "@roster-lock/types";
import { LuaFactory } from "wasmoon";
import { getOrCreate } from "./util";
import { parseLuaError } from "./error";

const getFactory = getOrCreate(() => new LuaFactory());

const MAX_GAS = 5_000_000;

// Inlined as a string so it runs inside the single gas-limited doString context.
const RNG_OVERRIDE_LUA = `
  do
    local _m = {}
    for k, v in pairs(math) do
      if k ~= "random" and k ~= "randomseed" then _m[k] = v end
    end
    math = _m
  end
  -- Lua 5.4 semantics: math.random() is a float in [0, 1), math.random(m)
  -- an integer in [1, m], math.random(m, n) an integer in [m, n]. randomInt
  -- excludes its upper bound, hence the + 1. math.random(0) (a raw 64-bit
  -- integer in Lua) is rejected: it can't round-trip through JSON.
  do
    local tointeger = math.tointeger
    local function integerArg(value, position)
      local integer = tointeger(value)
      if integer == nil then
        error("bad argument #" .. position .. " to 'random' (number has no integer representation)", 3)
      end
      return integer
    end
    function math.random(m, n)
      if m == nil and n == nil then return randomFloat() end
      local low, high
      if n == nil then
        low, high = 1, integerArg(m, 1)
        if high == 0 then error("bad argument #1 to 'random' (math.random(0) is not supported)", 2) end
      else
        low, high = integerArg(m, 1), integerArg(n, 2)
      end
      if low > high then error("bad argument #" .. (n == nil and 1 or 2) .. " to 'random' (interval is empty)", 2) end
      return randomInt(low, high + 1)
    end
  end
  function math.randomseed() error("math.randomseed is disabled") end
`;

// require() runs inside the script's own Lua thread, so required code counts
// toward the gas limit like everything else. The host only finds the source
// (globals.requireScript is synchronous); loading, caching by resolved path,
// and cycle detection happen here. Like Lua's own require, a module that
// returns nothing is cached as true.
const REQUIRE_LUA = `
  do
    local requireSource = __requireSource
    __requireSource = nil
    local cache, loading = {}, {}
    local currentPath = __entryPath
    __entryPath = nil
    function require(path)
      local found = requireSource(path, currentPath)
      local key = found.path
      if cache[key] ~= nil then return cache[key] end
      if found.type == "config" then
        cache[key] = found.value
        return found.value
      end
      if loading[key] then error("Circular require: " .. key, 2) end
      local chunk, loadError = load(found.content, "@" .. key, "t")
      if not chunk then error(loadError, 0) end
      loading[key] = true
      local previousPath = currentPath
      currentPath = key
      local ok, result = pcall(chunk)
      currentPath = previousPath
      loading[key] = nil
      if not ok then error(result, 0) end
      if result == nil then result = true end
      cache[key] = result
      return result
    end
  end
`;

export const runLuaScript: UntrustedScript<any>["runScript"] = async function(
  globals, input, script, initialMethod, scriptPath
) {
  const factory = getFactory();
  const lua = await factory.createEngine();

  try {
    // Block filesystem access
    lua.global.set("dofile", undefined);
    lua.global.set("loadfile", undefined);
    lua.global.set("loadstring", undefined);
    lua.global.set("io", undefined);
    lua.global.set("os", undefined);

    // Staged as __debug so Lua's built-in debug library survives long enough for the gas hook setup
    lua.global.set("log", (...args: any) => globals.log(...args));

    // RNG globals (referenced by RNG_OVERRIDE_LUA)
    lua.global.set("randomFloat", () => globals.randomFloat());
    lua.global.set("randomInt", (min: number, max: number) => globals.randomInt(min, max));
    lua.global.set("shuffleIndexes", (length: number) => globals.shuffleIndexes(length, 1));

    // Piece globals
    lua.global.set("getPieceMeta", (pieceType: string, pieceId: string) =>
      globals.getPieceMeta(pieceType, pieceId)
    );
    lua.global.set("getAvailablePieces", (pieceType: string) =>
      globals.getAvailablePieces(pieceType)
    );

    // Module lookup - see REQUIRE_LUA, which wraps this and then hides it.
    lua.global.set("__requireSource", (path: string, fromPath: string) => globals.requireScript(path, fromPath));
    lua.global.set("__entryPath", scriptPath);

    // Input globals
    lua.global.set("scriptPurpose", input.type);
    if (input.type === "piece-user-validation") {
      lua.global.set("pieceType", input.pieceType);
      lua.global.set("selection", input.input);
    } else if (input.type === "piece-merge") {
      lua.global.set("pieceType", input.pieceType);
      lua.global.set("users", input.users);
      lua.global.set("selection", input.input);
    } else if (input.type === "global-validation") {
      lua.global.set("pieceTypes", input.pieceTypes);
      lua.global.set("users", input.users);
      lua.global.set("selection", input.input);
    } else {
      throw new Error("Unknown Input Type");
    }

    // Pass the script as a global so load() can give it its own line numbering.
    lua.global.set("__userScript", script);

    // The gas-limit hook, RNG override, user script, and main() call all run in
    // one doString so the debug hook stays active for the entire execution.
    // The user script is loaded via load() so error line numbers match the user's file.
    try {
      return await lua.doString(`
      do
        local _gas = 0
        debug.sethook(function()
          _gas = _gas + 1
          if _gas > ${MAX_GAS} then error("Gas limit exceeded") end
        end, "", 1)
      end
      debug = nil

      ${RNG_OVERRIDE_LUA}

      ${REQUIRE_LUA}

      local _fn, _err = load(__userScript, "@script", "t")
      if not _fn then error(_err) end
      _fn()

      if type(${initialMethod}) ~= "function" then
        error("No ${initialMethod} function defined in script")
      end
      local _ok, _val = pcall(${initialMethod})
      if not _ok then error(_val, 0) end
      return _val
    `);
    } catch (e) {
      const rawMessage = e instanceof Error ? e.message : String(e);
      if (rawMessage.includes("Gas limit exceeded")) throw new Error("Script gas limit exceeded");
      throw parseLuaError(e);
    }
  } finally {
    lua.global.close();
  }
};
