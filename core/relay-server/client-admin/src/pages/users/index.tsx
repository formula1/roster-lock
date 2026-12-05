import { RouteObject } from "react-router";
export * from "./paths";

import { Users } from "./root";
import { UserItem } from "./item";

export const usersRoutes: RouteObject[] = [{
  path: "users",
  children: [
    { index: true, element: <Users /> },
    { path: ":username", element: <UserItem /> },
  ],
}];
