So the problem with connection mode. Initially, direct-tcp used the ipaddress of the host and no coordinator would be used. I don't know how room was supposed to work and internal would likely be custom. But an important part with internal is that it might have multiple options internally. A game might implement direct tcp, webrtc or websocket room internally that we wouldn't know about.


Now I'd like to leave the connecting to a coordinator

# Game Launcher Coordinator
```typescript

```
a game launcher will have a record of coordinators it can use
```typescript
type CoordinatorType = string;
type GameLauncherOption<T> = {
  title: string,
  description: string,
  // Will be create a form through @rjsf/core
  userArgs: JSONSchema<T>,
  defaultArgs: T,
}

type GameLauncherPlugin<T> = {
  //
  supportedConnectionModes: Record<CoordinatorType, {
    title: string,
    description: string,
    userArgs: AnySchema,
    defaultArgs: any
  }>
}
```

Ideally I can keep making coordinators in `plugins/game-launcher/shared` and as a game supports them we can import the coordinator and add it to the game launcher.


# Coordinator's `userArgs`
Each coordinator should have a "userArgs" JSONSchema which will create a form using `@rjsf/core`. Users can supply custom arguments that will change how the coordinator runs

## Example - Direct IP Coordinator
Direct ip coordinator will have `hostPort` which will change the port that will be used for outside connections. This can potentially allow multiple games hosted by the same player or use a shared port that has already been forwarded by within the router.


# Standardize the `ConnectionConfig`
When running `launcher.startGame` the `ConnectionConfig` should look like
```typescript
type ConnectionConfig = {
  type: CoordinatorType, // should be an item in `supportedConnectionModes`
  url: string // The url to connect to, this should be provided by the relayRoom
  userArgs: any, // supports port or other custom configuration
}
```

# Related to Direct IP Coordinator
Before the host would be decided within the matchmaking room. Now the host should be decided within the game coordinator.