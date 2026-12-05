

// The game handles the selection however it wants (e.g. its own pick/ban
// phase) and each machine passes the result in locally as
// gameControlledSelections. It isn't exchanged - it lands in the final
// selection, so the relay's final-selection comparison fails the room if
// machines disagree.
export type SelectionGameControlledConfig = {
  type: "game-controlled",
};
