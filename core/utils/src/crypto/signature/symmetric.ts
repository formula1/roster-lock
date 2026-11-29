
import { strToBuffer, uint8ArrayToHex, hexToUint8Array } from "../../string";

// Use HMAC

export type SymmetricSignatureKey = string & { readonly __brand: "SignatureKey" };

export const SIGNATURE_SYMMETRIC = {
  generateKey: generateSymmetricSignatureKey,
  createSignature: createSymmetricMessageSignature,
  verifySignature: verifySymmetricMessageSignature,
  isKey: isSymmetricSignatureKey,
  checkKey: checkSymmetricSignatureKey,
}

// The format generateSymmetricSignatureKey produces, and what production keys
// must be: 32 bytes as 64 hex characters (`openssl rand -hex 32` makes one).
// A key in this format is hex-decoded; any other non-empty string is used as
// its UTF-8 bytes (HMAC takes a key of any length), so a development key like
// "not so secret" still signs and verifies - it's just only as strong as the
// string. See README.md for the env vars that hold these keys.
const SYMMETRIC_SIGNATURE_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

export function isSymmetricSignatureKey(value: unknown): value is SymmetricSignatureKey {
  return typeof value === "string" && SYMMETRIC_SIGNATURE_KEY_REGEX.test(value);
}

function symmetricKeyBytes(key: string) {
  if(!key) throw new Error("Symmetric signature key is empty");
  return isSymmetricSignatureKey(key) ? hexToUint8Array(key) : strToBuffer(key);
}

export type SymmetricKeyCheckOptions = {
  // Env var or config name, for the messages.
  name: string;
  // true: a key that isn't 64 hex chars throws. false: it warns (once per
  // name) and is used as-is.
  production: boolean;
  warn?: (message: string) => void;
};

const warnedKeyNames = new Set<string>();

// Call where a key is loaded from env/config. Missing or empty always throws;
// a key that isn't 64 hex characters throws in production and only warns
// otherwise.
export function checkSymmetricSignatureKey(
  value: string | undefined, { name, production, warn = console.warn }: SymmetricKeyCheckOptions,
): SymmetricSignatureKey {
  if(!value) throw new Error(`Missing ${name}`);
  if(isSymmetricSignatureKey(value)) return value;
  const message = `${name} should be a 32-byte hex string (64 hex characters, \`openssl rand -hex 32\`)`;
  if(production) throw new Error(message);
  if(!warnedKeyNames.has(name)){
    warnedKeyNames.add(name);
    warn(`${message}; using it as-is because this isn't production.`);
  }
  return value as SymmetricSignatureKey;
}

export function generateSymmetricSignatureKey(): SymmetricSignatureKey {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return uint8ArrayToHex(bytes) as SymmetricSignatureKey;
}


export async function createSymmetricMessageSignature(
  key: SymmetricSignatureKey,
  message: string
): Promise<string> {
  const keyData = symmetricKeyBytes(key);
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
