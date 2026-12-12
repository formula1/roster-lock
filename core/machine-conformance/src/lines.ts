import type { Readable } from "node:stream";

// Splits a stream into lines on "\n" only. node:readline also breaks on
// U+2028/U+2029, which JSON.stringify leaves unescaped inside strings - so it
// would cut a JSON message in half. The adapter protocol is "\n"-delimited.
export function onLines(stream: Readable, onLine: (line: string) => void){
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while((index = buffer.indexOf("\n")) !== -1){
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if(line.trim()) onLine(line);
    }
  });
}
