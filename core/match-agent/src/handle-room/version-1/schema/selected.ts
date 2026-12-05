import { UserInput, SelectedPiece, GameControlledSelections } from "@roster-lock/types";
import { z, ZodType } from "zod";

const SelectedPieceSchema: ZodType<SelectedPiece> = z.lazy(() =>
  z.object({
    id: z.string(),
    required: z.record(z.string(), z.object({
      mandatory: z.array(SelectedPieceSchema),
      selectable: z.array(SelectedPieceSchema),
    })),
  }).strict()
);

export const UserSelectionSchema: z.ZodType<UserInput["userSelection"]> = z.record(z.string(), z.array(SelectedPieceSchema));

// Shape only - runSelection checks it against each piece type's strategy
// ("shared" needs an array, "personal" a record of every PlayerId).
export const GameControlledSelectionsSchema: z.ZodType<GameControlledSelections> = z.record(
  z.string(),
  z.union([z.array(SelectedPieceSchema), z.record(z.string(), z.array(SelectedPieceSchema))]),
);
