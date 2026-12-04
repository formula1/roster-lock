import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runRelayOAuthConformanceSuite } from "@roster-lock/relay-conformance";
import { createCloudflareHarness } from "./harness";

runRelayOAuthConformanceSuite(createCloudflareHarness(), { describe, it, expect, beforeAll, afterAll });
