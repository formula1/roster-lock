
import { z } from "zod";

// One of a game launcher's connection modes (core/types' ConnectionModeOption),
// as its admin's match-agent reported it. userArgs are each player's own
// settings - this registry only needs to know which coordinators a game
// supports.
const connectionModeSchema = z.object({
  title: z.string(),
  description: z.string(),
  userArgs: z.unknown(),
  defaultArgs: z.unknown(),
}).strict();

export const addGameBodySchema = z.object({
  engineSha: z.string().min(1),
  gamePluginPackage: z.string().min(1),
  gamePluginVersion: z.string().min(1),
  // By coordinator type - a room can only use this deployment's coordinator
  // if it's listed here.
  supportedConnectionModes: z.record(z.string().min(1), connectionModeSchema)
    .refine((modes) => Object.keys(modes).length > 0, "needs at least one connection mode"),
  // Set even when empty ({}) - see GameLauncherPlugin.gameConfigSchema.
  gameConfigSchema: z.unknown(),
  publicInfo: z.object({
    title: z.string().min(1),
    description: z.string(),
    // The machines the game runs on, as its admin's match-agent reported.
    supportedPlatforms: z.array(z.object({ platform: z.string(), arch: z.string() }).strict()),
  }).strict(),
}).strict();
export type AddGameBody = z.infer<typeof addGameBodySchema>;

const identitySchema = z.object({
  machineId: z.string().min(1),
  publicKey: z.string().min(1),
  displayName: z.string().min(1),
  playerCount: z.number().int().min(1),
}).strict();

export const createRoomBodySchema = z.object({
  title: z.string().min(1),
  rosterConfig: z.any(),
  engineSha: z.string().min(1),
  gamePluginPackage: z.string().min(1),
  // Bounded below by 2 (a room of 1 can't ever start) and, in principle, above
  // by the selection config's own player maximum - this route only enforces
  // the lower bound; enforcing the upper bound needs a selection-config-aware
  // check that isn't wired up yet (see general-plan.md).
  maxPlayers: z.number().int().min(2),
  gameConfig: z.unknown(),
  creator: identitySchema,
  timestamp: z.number(),
  signature: z.string(),
}).strict();
export type CreateRoomBody = z.infer<typeof createRoomBodySchema>;

export const joinRoomBodySchema = z.object({
  player: identitySchema,
  timestamp: z.number(),
  signature: z.string(),
}).strict();
export type JoinRoomBody = z.infer<typeof joinRoomBodySchema>;

export const selectionReadyBodySchema = z.object({
  publicKey: z.string().min(1),
  timestamp: z.number(),
  signature: z.string(),
}).strict();
export type SelectionReadyBody = z.infer<typeof selectionReadyBodySchema>;
