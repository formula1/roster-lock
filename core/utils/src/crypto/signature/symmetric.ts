
import { strToBuffer, uint8ArrayToHex, hexToUint8Array } from "../../string";

// Use HMAC

export type SymmetricSignatureKey = string & { readonly __brand: "SignatureKey" };

export const SIGNATURE_SYMMETRIC = {
  generateKey: generateSymmetricSignatureKey,
  createSignature: createSymmetricMessageSignature,
  verifySignature: verifySymmetricMessageSignature,
  isKey: isSymmetricSignatureKey,
  assertKey: assertSymmetricSignatureKey,
}

// The format generateSymmetricSignatureKey produces: 32 bytes as 64 hex
// characters (`openssl rand -hex 32` makes one too). Keys are hex-decoded
// before use, and hexToUint8Array doesn't reject bad input - a non-hex string
// like "my-secret" decodes to mostly zero bytes - so createSignature refuses
// any key not in this format rather than silently signing with a weak one.
// See README.md for the env vars that hold these keys.
const SYMMETRIC_SIGNATURE_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

export function isSymmetricSignatureKey(value: unknown): value is SymmetricSignatureKey {
  return typeof value === "string" && SYMMETRIC_SIGNATURE_KEY_REGEX.test(value);
}

export function assertSymmetricSignatureKey(
  value: unknown, name = "key",
): asserts value is SymmetricSignatureKey {
  if(!isSymmetricSignatureKey(value)){
    throw new Error(`${name} must be a 32-byte hex string (64 hex characters)`);
  }
}

export function generateSymmetricSignatureKey(): SymmetricSignatureKey {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return uint8ArrayToHex(bytes) as SymmetricSignatureKey;
}


export async function createSymmetricMessageSignature(
  key: SymmetricSignatureKey,
  message: string
): Promise<string> {
  assertSymmetricSignatureKey(key);
  const keyData = hexToUint8Array(key);
  const messageData = strToBuffer(message);
  
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  
  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    messageData
  );
  
  return uint8ArrayToHex(new Uint8Array(signatureBuffer))
}


export async function verifySymmetricMessageSignature(
  key: SymmetricSignatureKey,
  message: string,
  signature: string
): Promise<boolean> {
  const expectedSignature = await createSymmetricMessageSignature(key, message);
  
  // Constant-time comparison
  if (signature.length !== expectedSignature.length) {
    return false;
  }
  
  let result = 0;
  for (let i = 0; i < signature.length; i++) {
    result |= signature.charCodeAt(i) ^ expectedSignature.charCodeAt(i);
  }
  
  return result === 0;
}
