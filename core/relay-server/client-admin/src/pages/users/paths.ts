import { relayPath } from "../../config";

export const UsersPaths = {
  get root() { return relayPath("/users"); },
  get item() { return relayPath("/users/:username"); },
};
