import { SelectedPiece, PlayerId } from "@roster-lock/types";
import { Validator } from "jsonschema";
import { SelectedPieceSchemaDef } from "../../../../shared/SelectedPiece";

// jsonschema's addSchema/$ref resolution runs ids through the URL
// constructor - a bare word like "SelectedPiece" isn't a valid URL and
// throws "Invalid URL", so this needs to look like one (unlike ajv, which
// accepts any string as a schema $id).
const SELECTED_PIECE_SCHEMA_ID = "https://roster-lock.internal/schemas/SelectedPiece";
// Points past the $id straight at the $defs entry. Registering the schema
// with a top-level $ref (i.e. spreading in SelectedPieceSchema, which is
// just `{ $ref: "#/$defs/SelectedPiece" }`) doesn't work here: jsonschema's
// scanner treats any schema object with a top-level $ref as a pointer, not
// a document, and never indexes its $id at all - so reference the $defs
// entry's full path directly instead of going through that alias.
const SELECTED_PIECE_REF = `${SELECTED_PIECE_SCHEMA_ID}#/$defs/SelectedPiece`;

function createValidator(){
  const validator = new Validator();

  validator.addSchema({
    $id: SELECTED_PIECE_SCHEMA_ID,
    ...SelectedPieceSchemaDef,
  }, SELECTED_PIECE_SCHEMA_ID);

  return validator;
}

// Script runners can't always tell an empty list from an empty map - a Lua
// `{}` is both, and wasmoon turns a fresh one into `{}`. So before the strict
// schema check, swap *empty* containers into the kind SelectedPiece expects at
// that position: `required` is a map ({}), `mandatory`/`selectable` and every
// piece list are arrays ([]). Non-empty values are never touched - the schema
// check below still rejects anything that is actually the wrong shape.
function isEmptyArray(value: unknown){
  return Array.isArray(value) && value.length === 0;
}
function isEmptyObject(value: unknown){
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 0
  );
}

function normalizePieceList(value: unknown): unknown {
  if(isEmptyObject(value)) return [];
  if(!Array.isArray(value)) return value;
  return value.map(normalizePiece);
}

function normalizePiece(value: unknown): unknown {
  if(typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const piece = value as Record<string, unknown>;
  if(!("required" in piece)) return piece;
  const required = isEmptyArray(piece.required) ? {} : piece.required;
  if(typeof required !== "object" || required === null || Array.isArray(required)){
    return { ...piece, required };
  }
  const normalizedRequired: Record<string, unknown> = {};
  for(const [pieceType, entry] of Object.entries(required)){
    if(typeof entry !== "object" || entry === null || Array.isArray(entry)){
      normalizedRequired[pieceType] = entry;
      continue;
    }
    const lists = { ...(entry as Record<string, unknown>) };
    if("mandatory" in lists) lists.mandatory = normalizePieceList(lists.mandatory);
    if("selectable" in lists) lists.selectable = normalizePieceList(lists.selectable);
    normalizedRequired[pieceType] = lists;
  }
  return { ...piece, required: normalizedRequired };
}

export function normalizeSharedResult(value: unknown): unknown {
  return normalizePieceList(value);
}

export function normalizePersonalResult(value: unknown): unknown {
  if(isEmptyArray(value)) return {};
  if(typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const normalized: Record<string, unknown> = {};
  for(const [playerId, list] of Object.entries(value)){
    normalized[playerId] = normalizePieceList(list);
  }
  return normalized;
}

export function castSharedResult(uncasted: unknown): Array<SelectedPiece> {
  const value = normalizeSharedResult(uncasted);
  const validator = createValidator();
  const result = validator.validate(value, {
    type: "array",
    items: { $ref: SELECTED_PIECE_REF },
  });
  if(!result.valid){
    throw result.errors;
  }
  return value as Array<SelectedPiece>;
}

export function castPersonalResult(uncasted: unknown): Record<PlayerId, Array<SelectedPiece>> {
  const value = normalizePersonalResult(uncasted);
  const validator = createValidator();
  const result = validator.validate(value, {
    type: "object",
    required: [],
    additionalProperties: {
      type: "array",
      items: { $ref: SELECTED_PIECE_REF },
    },
  });
  if(!result.valid){
    throw result.errors;
  }
  return value as Record<PlayerId, Array<SelectedPiece>>;
}
