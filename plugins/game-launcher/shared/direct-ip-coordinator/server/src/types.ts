import { DurableObjectNamespace } from "@cloudflare/workers-types";
import { SymmetricSignatureKey } from "@roster-lock/utils";

export interface Env {
  RENDEZVOUS_ROOM: DurableObjectNamespace;
  ENVIRONMENT: string;
  // Shared with the matchmaker that delegates to this coordinator. relay-server
  // never sees it: the matchmaker hands it a per-room key derived from it
  // (ROOM_WEBHOOK_KEY), which this worker re-derives to check the webhook
  // signatures (see wrangler.toml).
  COORDINATOR_API_KEY: SymmetricSignatureKey;
  // Comma-separated STUN URLs - handed to tunnelling peers, and used by the
  // join-time network check (two or more lets it spot a symmetric NAT).
  ICE_SERVERS?: string;
  // Signs /network-check results (SIGNATURE.ASYMMETRIC private key, hex), so
  // a matchmaker can trust "this player can host" without trusting the
  // player. Its public half is matchmaking's COORDINATOR_PUBLIC_KEY. Unset:
  // results go out unsigned, and matchmakers treat nobody as able to host.
  COORDINATOR_SIGNING_KEY?: string;
}

export type RoomMachine = {
  machineId: string,
  publicKey: string,
  displayName: string,
  playerCount: number,
};
