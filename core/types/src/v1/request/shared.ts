import { PieceId, PieceType, PlayerId } from "../shared";

export type SelectedPiece = {
  id: PieceId,
  // selected: "selected" | "required",
  required: Record<PieceType, {
    mandatory: Array<SelectedPiece>,
    selectable: Array<SelectedPiece>
  }>
};


export type UserSelection = Record<PieceType, Array<SelectedPiece>>;

// The game's own result for every "game-controlled" piece type (e.g. a
// pick/ban phase the game ran itself before the room). "shared" piece types
// take an array; "personal" ones a record keyed by PlayerId
// (`${machinePublicKey}:${localPlayerIndex}`). Never sent to other machines -
// it ends up in the final selection, so the relay's final-selection
// comparison is what catches machines that disagree.
export type GameControlledSelections = Record<PieceType, (
  | Array<SelectedPiece>
  | Record<PlayerId, Array<SelectedPiece>>
)>;
