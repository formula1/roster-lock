# Lets make it public
plugins/game-launcher/shared/direct-ip-coordinator/client/package.json:3
Since the server will be public we might as well just make the client public as well.


# Upgrade should fail if doesn't exist
plugins/game-launcher/shared/direct-ip-coordinator/server/src/RendezvousRoom.ts:168
Here we are accepting peer even if the room wasn't successfully created and is no longer open.


# Should delete room after completion
plugins/game-launcher/shared/direct-ip-coordinator/server/src/RendezvousRoom.ts:428
After `answerDelivered` we should note the answer has completed
Maybe when the data channel completed in the client we can consider the room completed and delete the whole thing. We want this server to be as clean as possible, minimal artifacts.


# Should delete room if tunnel fails
plugins/game-launcher/shared/direct-ip-coordinator/server/src/RendezvousRoom.ts:432
If the tunnel fails we should delete the room entirely


# Can we minimize the exports
plugins/game-launcher/shared/direct-ip-coordinator/client/src/index.ts
If we need to import something for a test we can import directly from the file. Meanwhile for the client to be used I expect only one function needs to be exported. If the consumer wants to know types they can use `Parameters<typof fn>` or `ReturnType<Awaited<typeof fn>>`. Export constants as needed but maybe we should document them.


# Multi User support
At the moment, this is expected to only support one host and one client. Can we change it to potentially support one host and multiple clients? On the webrtc side, I'm not entirely sure how it would work but heres some thoughts

- Host creates its connections
  - starts up it's binary which listens for tcp connections on a port
  - for each client
    - creates a webrtc connection for that client
    - creates a tcp that connects to the binary's port
- Client creates its connection
  - creates a webrtc connection to host
  - creates local server which listens for tcp connections on a random port
  - starts up its binary which will send messages to the local server

I expect the client won't need changes but the host will


# Admin
Should we add an admin client? We don't need to at the moment but it would be nice to know total completed, failed and active