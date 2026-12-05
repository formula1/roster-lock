#!/usr/bin/env -S npx tsx
// The TS adapter: serves TS_IMPLEMENTATION over the adapter protocol on
// stdin/stdout. Run by this package's own tests to check the suite end to end.

import { onLines } from "./lines.js";
import { TS_IMPLEMENTATION, errorMessage } from "./ts-implementation.js";
import { AdapterRequest, AdapterResponse } from "./adapter-protocol.js";

// Anything a library logs must not land on stdout, where it would corrupt
// the line protocol.
console.log = (...args: Array<unknown>) => console.error(...args);

// A stray rejection inside an implementation shouldn't take the adapter (and
// every later check) down with it - log it and keep serving.
process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection in implementation:", errorMessage(reason));
});

function write(response: AdapterResponse){
  process.stdout.write(JSON.stringify(response) + "\n");
}

onLines(process.stdin, async (line) => {
  let request: AdapterRequest;
  try {
    request = JSON.parse(line);
  }catch(e){
    console.error("unparseable request", line.slice(0, 200));
    return;
  }
  const handler = (TS_IMPLEMENTATION as Record<string, (input: unknown) => Promise<unknown>>)[request.op];
  if(!handler){
    write({ id: request.id, ok: false, error: `unknown op ${request.op}` });
    return;
  }
  try {
    write({ id: request.id, ok: true, output: await handler(request.input) });
  }catch(e){
    write({ id: request.id, ok: false, error: errorMessage(e) });
  }
});
