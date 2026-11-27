import { ConnectionSetup } from "@roster-lock/types";
import { GAME_COORDINATOR_TYPE, GAME_COORDINATOR_URL } from "../globals/env";

// The ConnectionSetup each participant hands their match-agent's start-game
// route: this deployment's game coordinator. It's the same for everyone -
// nobody is named host; the coordinator decides who hosts and how everyone
// connects, using each player's own settings for it.
export function connectionSetup(): ConnectionSetup {
  return { type: GAME_COORDINATOR_TYPE, url: GAME_COORDINATOR_URL };
}
