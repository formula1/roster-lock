import { SIGNATURE, canonicalJSONStringify } from "@roster-lock/utils";
import { RoomConfig, RoomCoordinator, RoomWebhookPayload, RoomFailureWebhookPayload } from "../types";
import { RoomType } from "./types";

type SymmetricSignatureKey = Parameters<typeof SIGNATURE.SYMMETRIC.createSignature>[0];

// The coordinator comes straight from the room's config - the matchmaker
// that created the room named it (see RoomCoordinator), so there's nothing to
// look up. `env` stays in the signature to match the call sites' shape.
export async function successWebhook(_env: RoomType['env'], config: RoomConfig){
  // `false` is a deliberate "this room has no game coordinator" choice
  // (see RoomConfig.coordinator) - nothing to notify, not an error.
  if(config.coordinator === false) return;
  const body: RoomWebhookPayload = { ...webhookConfig(config, config.coordinator), timestamp: Date.now() };
  await runWebhook(config.coordinator.webhookKey, config.coordinator.successWebhookUrl, body);
}

export async function failWebhook(_env: RoomType['env'], config: RoomConfig, reason: string, failedMachine: string){
  if(config.coordinator === false) return;
  if(!config.coordinator.failureWebhookUrl) return;
  const body: RoomFailureWebhookPayload = {
    ...webhookConfig(config, config.coordinator),
    failedReason: reason,
    failedMachine,
    timestamp: Date.now(),
  };
  await runWebhook(config.coordinator.webhookKey, config.coordinator.failureWebhookUrl, body);
}

// Everything but the coordinator itself - its webhookKey must never be
// sent anywhere - plus the nonce the coordinator re-derives that key with.
function webhookConfig(
  { coordinator: _coordinator, ...rest }: RoomConfig, coordinator: RoomCoordinator,
): Omit<RoomWebhookPayload, "timestamp">{
  return { ...rest, webhookKeyNonce: coordinator.webhookKeyNonce };
}

async function runWebhook(webhookKey: RoomCoordinator["webhookKey"], url: string, body: any){
  const webhookController = new AbortController();
  const timeoutController = new AbortController();
  try {
    await Promise.race([
      runFetch(webhookKey, url, body, webhookController.signal),
      delay(5_000, timeoutController.signal).then(()=>{
        throw new Error("Webhook timeout");
      }),
    ])
  }finally{
    webhookController.abort();
    timeoutController.abort();
  }
}

async function runFetch(apiKey: string, url: string, body: any, abortSignal: AbortSignal){
  const bodyAsString = canonicalJSONStringify(body);
  const signature = await SIGNATURE.SYMMETRIC.createSignature(apiKey as SymmetricSignatureKey, bodyAsString);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': signature,
    },
    body: bodyAsString,
    signal: abortSignal,
  });
  if(!response.ok){
    throw new Error(`Webhook failed: ${response.status} ${response.statusText}`);
  }
}

async function delay(timeoutMs: number, abortSignal: AbortSignal){
  return new Promise((resolve, reject)=>{
    const to = setTimeout(resolve, timeoutMs);
    abortSignal.addEventListener("abort", ()=>{
      clearTimeout(to);
      reject(new Error("Aborted"));
    });
  });
}
