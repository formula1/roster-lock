import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runRelayOAuthConformanceSuite } from "@roster-lock/relay-conformance";
import { createSingleHostHarness } from "./harness";

runRelayOAuthConformanceSuite(createSingleHostHarness(), { describe, it, expect, beforeAll, afterAll });
