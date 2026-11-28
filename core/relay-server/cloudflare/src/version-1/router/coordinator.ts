import { z, ZodType } from "zod";
import { RoomCoordinator } from "../types";

// A game coordinator, as a matchmaker names it in a create-room request (see
// RoomCoordinator). Shared by the create-room route and the Room DO, which
// re-validates the config it's handed.
export const roomCoordinatorCaster: ZodType<RoomCoordinator> = z.object({
  successWebhookUrl: z.url(),
  failureWebhookUrl: z.url().optional(),
  webhookSecret: z.string().refine(validWebhookSecret),
}).strict();

function validWebhookSecret(secret: string){
  if(secret.length < 32) return false;
  if(!/^[A-Za-z0-9+/=]+$/.test(secret)) return false;
  return true;
}
