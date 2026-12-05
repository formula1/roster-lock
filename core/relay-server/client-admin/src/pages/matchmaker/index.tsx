import { RouteObject } from "react-router";
export * from "./paths";

import { MatchMakers } from "./root";
import { MatchMakerItem } from "./item";

export const matchMakerRoutes: RouteObject[] = [{
  path: "matchmakers",
  children: [
    { index: true, element: <MatchMakers /> },
    { path: ":matchMakerId", element: <MatchMakerItem /> },
  ],
}];
