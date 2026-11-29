import { Router, json } from 'express';
import { z, ZodType } from 'zod';
import { RoomWebhookPayload, RoomFailureWebhookPayload } from '../types';
import { WebRTCRoom } from '../WRTCRoom';
import { HTTPError } from '../utils/errors';
import { assertSymmetricSignatureKey } from '@roster-lock/utils';
import { ROOM_WEBHOOK_KEY } from '@roster-lock/room-utils';

// The api key this coordinator shares with the matchmaker that delegates to
// it. The relay never sees it: the matchmaker hands the relay a per-room key
// derived from it (ROOM_WEBHOOK_KEY), the relay signs these webhooks with
// that, and this server re-derives it from the webhook body to check.
const COORDINATOR_API_KEY = process.env.COORDINATOR_API_KEY;
if(!COORDINATOR_API_KEY) throw new Error("Missing COORDINATOR_API_KEY");
assertSymmetricSignatureKey(COORDINATOR_API_KEY, "COORDINATOR_API_KEY");
const MAX_AGE = 60 * 1000; // 1 minute

export const router = Router({ mergeParams: true });

const roomCompleteCaster: ZodType<RoomWebhookPayload> = z.object({
  matchmakerId: z.string(),
  roomId: z.string(),
  rosterConfigHash: z.string(),
  machines: z.array(z.object({
    machineId: z.string(),
    publicKey: z.string(),
    displayName: z.string(),
    playerCount: z.number(),
  }).strict()),
  webhookKeyNonce: z.string(),
  timestamp: z.number(),
}).strict();

router.post('/room-complete', json(), async (req, res, next) => {
  try {
    const signature = req.headers['x-signature'];
    if(typeof signature !== "string"){
      throw new HTTPError(400, 'Invalid signature');
    }

    const casted = roomCompleteCaster.safeParse(req.body);
    if(!casted.success){
      throw new HTTPError(400, 'Invalid request body');
    }
    if(casted.data.timestamp < Date.now() - MAX_AGE){
      throw new HTTPError(400, 'Request too old');
    }

    const isValid = await ROOM_WEBHOOK_KEY.verifyWebhook(COORDINATOR_API_KEY, req.body, signature);
    if(!isValid) throw new HTTPError(401, 'Invalid signature');

    WebRTCRoom.createRoom(casted.data);

    res.json({ status: 'ok' });

  }catch(e){
    next(e);
  }
});

const roomFailureCaster: ZodType<RoomFailureWebhookPayload> = z.object({
  matchmakerId: z.string(),
  roomId: z.string(),
  rosterConfigHash: z.string(),
  machines: z.array(z.object({
    machineId: z.string(),
    publicKey: z.string(),
    displayName: z.string(),
    playerCount: z.number(),
  }).strict()),
  webhookKeyNonce: z.string(),
  timestamp: z.number(),
  failedMachine: z.string(),
  failedReason: z.string(),
}).strict();
router.post("/room-failure", json(), async (req, res, next)=>{
  try {
    const signature = req.headers['x-signature'];
    if(typeof signature !== "string"){
      throw new HTTPError(400, 'Invalid signature');
    }
    // Shape-checked first: the room's key is re-derived from the body.
    const parsed = roomFailureCaster.safeParse(req.body);
    if(!parsed.success){
      throw new HTTPError(400, 'Invalid request body');
    }

    const isValid = await ROOM_WEBHOOK_KEY.verifyWebhook(COORDINATOR_API_KEY, req.body, signature);
    if(!isValid) throw new HTTPError(401, 'Invalid signature');

    res.json({ status: 'ok' });

  }catch(e){
    next(e);
  }
})
