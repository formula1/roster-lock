
let ID_COUNTER = 0;
export function uniqueId(){
  return [
    padString(Date.now().toString(32), 8),
    padString((ID_COUNTER++).toString(32), 8),
    padString(Math.random().toString(32).substring(2, 10), 8),
  ].join("-");
}

export function padString(str: string, length: number, padChar: string = "0"){
  if(str.length >= length) return str.slice(0, length);
  return padChar.repeat(length - str.length) + str;
}

export function strToBuffer(str: string) {
  return new TextEncoder().encode(str);
}

export function bufferToStr(buffer: Uint8Array){
  return new TextDecoder().decode(buffer);
}

export function uint8ArrayToHex(array: Uint8Array){
  return Array.from(array)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

const HEX_REGEX = /^(?:[0-9a-fA-F]{2})*$/;

// Throws on anything that isn't whole hex bytes, rather than silently turning
// bad pairs into 0 or dropping an odd trailing character.
export function hexToUint8Array(hexStr: string){
  if(!HEX_REGEX.test(hexStr)) throw new Error("Invalid hex string");
  const bytes = new Uint8Array(hexStr.length / 2);
  for(let i = 0; i < bytes.length; i++){
    bytes[i] = parseInt(hexStr.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}


export function fileExtension(filepath: string){
  const normalized = filepath.replaceAll("\\", "/");
  const fileName = normalized.split("/").pop();
  if(!fileName) return;
  const lastDot = fileName.lastIndexOf(".");
  if(lastDot === -1) return;
  if(lastDot === 0) return;
  return fileName.slice(lastDot)
}
