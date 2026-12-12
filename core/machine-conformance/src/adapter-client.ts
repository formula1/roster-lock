import { spawn, ChildProcess } from "node:child_process";
import { onLines } from "./lines.js";
import { AdapterOpName, AdapterOps, AdapterRequest, AdapterResponse } from "./adapter-protocol.js";

// How to start an implementation's adapter. Each implementation's own test
// file supplies one (like a RelayHarness for the relay suite).
export type AdapterCommand = {
  command: string,
  args: Array<string>,
  cwd?: string,
  env?: NodeJS.ProcessEnv,
};

export type OpResult<T> = { ok: true, output: T } | { ok: false, error: string };

export class AdapterClient {
  private child: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, (response: AdapterResponse) => void>();
  private stderr = "";
  private exitReason: string | null = null;
  private exited: Promise<void>;

  constructor(adapter: AdapterCommand, private timeoutMs = 30_000){
    this.child = spawn(adapter.command, adapter.args, {
      cwd: adapter.cwd,
      env: adapter.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr!.on("data", (chunk) => { this.stderr += chunk.toString(); });
    this.exited = new Promise((resolve) => {
      this.child.on("exit", (code, signal) => {
        const reason = `adapter exited (code ${code}, signal ${signal})`;
        this.exitReason = reason;
        for(const [id, settle] of this.pending){
          settle({ id, ok: false, error: `${reason}\n${this.stderrTail()}` });
        }
        this.pending.clear();
        resolve();
      });
    });
    onLines(this.child.stdout!, (line) => {
      let response: AdapterResponse;
      try {
        response = JSON.parse(line);
      }catch{
        this.stderr += `\n[suite] adapter wrote a line that isn't JSON: ${line.slice(0, 200)}`;
        return;
      }
      const settle = this.pending.get(response.id);
      if(!settle) return;
      this.pending.delete(response.id);
      settle(response);
    });
  }

  // Sends one op. Resolves with the adapter's answer, whether it succeeded or
  // reported an error - only a broken adapter (timeout, crash) rejects.
  call<Op extends AdapterOpName>(op: Op, input: AdapterOps[Op]["input"]): Promise<OpResult<AdapterOps[Op]["output"]>> {
    const id = this.nextId++;
    const request: AdapterRequest<Op> = { id, op, input };
    // A crashed adapter would never answer - fail every later call at once
    // instead of letting each one wait out the timeout.
    if(this.exitReason) return Promise.reject(new Error(`${this.exitReason}\n${this.stderrTail()}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`adapter timed out after ${this.timeoutMs}ms on "${op}"\n${this.stderrTail()}`));
      }, this.timeoutMs);
      this.pending.set(id, (response) => {
        clearTimeout(timer);
        resolve(response.ok
          ? { ok: true, output: response.output as AdapterOps[Op]["output"] }
          : { ok: false, error: response.error });
      });
      this.child.stdin!.write(JSON.stringify(request) + "\n");
    });
  }

  stderrTail(){
    return this.stderr.slice(-2000);
  }

  async close(){
    if(this.child.exitCode !== null) return;
    this.child.stdin!.end();
    const killTimer = setTimeout(() => this.child.kill(), 2_000);
    await this.exited;
    clearTimeout(killTimer);
  }
}
