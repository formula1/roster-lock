import { HTTPRouter } from "../utils/http-router";
import { WebSocketRouter } from "../utils/websocket-router";
import { createRoom, getMachines, getPluginManifest, getRoomPluginManifest, roomWebSocket } from "./room";
import { adminRouter } from "./admin";
import { matchmakerRouter } from "./matchmaker";

export function createV1Routers() {
  const httpRouter = new HTTPRouter();
  const wsRouter = new WebSocketRouter();

  httpRouter.use("/admin", adminRouter);
  httpRouter.use("/matchmaker", matchmakerRouter);

  httpRouter.post("/room", createRoom);
  httpRouter.get("/room/:roomId/machines", getMachines);
  httpRouter.get("/room/:roomId/plugin-manifest", getRoomPluginManifest);
  httpRouter.get("/plugin-manifest", getPluginManifest);

  wsRouter.mount("/room/:roomId", roomWebSocket);

  return { httpRouter, wsRouter };
}
