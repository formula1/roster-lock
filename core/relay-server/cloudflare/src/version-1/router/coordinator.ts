import { z, ZodType } from "zod";
import { RoomCoordinator } from "../types";

// A game coordinator, as a matchmaker names it in a create-room request (see
// RoomCoordinator). Shared by the create-room route and the Room DO, which
// re-validates the config it's handed.
export const roomCoordinatorCaster: ZodType<RoomCoordinator> = z.object({
  successWebhookUrl: z.url(),
  failureWebhookUrl: z.url().optional(),
  // HMAC-SHA256 output, hex - see ROOM_WEBHOOK_KEY.
  webhookKey: z.string().regex(/^[0-9a-f]{64}$/),
  webhookKeyNonce: z.string().min(16).max(128),
}).strict();
