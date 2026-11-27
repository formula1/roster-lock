import { Command } from "commander";
import { runIntegration } from "./run";
import { setupServers, dockerComposeUp } from "./setupServers";

const program = new Command();

program
  .name("mugen-integration")
  .description("Orchestration CLI for the mugen example - drives ikemen-go end-to-end through match-agent");

program
  .command("run")
  .description(
    "Full pipeline: docker compose up, a match-agent per player (each installing its own plugins and Ikemen GO), " +
    "server setup, a one-round single match you play in two real Ikemen GO windows, then a check that both " +
    "match-agents recorded the result"
  )
  .action(async ()=>{
    await runIntegration();
  });

program
  .command("server-setup")
  .description("docker compose up, then register titled-room/direct-ip-coordinator with relay-room's admin API (assumes docker services aren't already up)")
  .action(async ()=>{
    await dockerComposeUp();
    await setupServers();
  });

program.parseAsync();
