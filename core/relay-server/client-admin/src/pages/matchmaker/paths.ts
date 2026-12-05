import { relayPath } from "../../config";

export const MatchMakerPaths = {
  get root() { return relayPath("/matchmakers"); },
  get item() { return relayPath("/matchmakers/:matchMakerId"); },
};
