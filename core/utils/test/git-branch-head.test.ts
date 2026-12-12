import { describe, it, expect, vi, afterEach } from "vitest";
import {
  parseGitRefAdvertisement, fetchGitBranchHead, createBranchHeadResolver, GitBranchHeadError,
} from "../src/git-branch-head";

const MAIN = "1111111111111111111111111111111111111111";
const OTHER = "2222222222222222222222222222222222222222";
const NEXT = "3333333333333333333333333333333333333333";

function pktLine(payload: string){
  return (payload.length + 4).toString(16).padStart(4, "0") + payload;
}

function advertisement(refs: Record<string, string>){
  const lines = Object.entries(refs).map(([ref, sha], index) => (
    pktLine(index === 0 ? `${sha} ${ref}\0multi_ack side-band-64k\n` : `${sha} ${ref}\n`)
  ));
  return pktLine("# service=git-upload-pack\n") + "0000" + lines.join("") + "0000";
}

function mockFetch(...responses: Array<string | Error>){
  const fetchMock = vi.fn();
  for(const response of responses){
    if(response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(new Response(response));
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("parseGitRefAdvertisement", () => {
  it("reads every ref, ignoring the service header and capabilities", () => {
    const refs = parseGitRefAdvertisement(advertisement({ HEAD: MAIN, "refs/heads/main": MAIN, "refs/heads/dev": OTHER }));
    expect(refs).toEqual(new Map([["HEAD", MAIN], ["refs/heads/main", MAIN], ["refs/heads/dev", OTHER]]));
  });

  it("throws on a body that isn't pkt-lines", () => {
    expect(() => parseGitRefAdvertisement("<html>nope</html>")).toThrow(GitBranchHeadError);
  });
});

describe("fetchGitBranchHead", () => {
  it("asks the repo's info/refs and returns the branch's commit", async () => {
    const fetchMock = mockFetch(advertisement({ "refs/heads/dev": OTHER, "refs/heads/main": MAIN }));
    expect(await fetchGitBranchHead("https://example.test/repo.git/", "main")).toBe(MAIN);
    expect(fetchMock.mock.calls[0][0]).toBe("https://example.test/repo.git/info/refs?service=git-upload-pack");
  });

  it("throws when the branch doesn't exist", async () => {
    mockFetch(advertisement({ "refs/heads/dev": OTHER }));
    await expect(fetchGitBranchHead("https://example.test/repo.git", "main")).rejects.toThrow(/no branch "main"/);
  });

  it("throws on an error status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    await expect(fetchGitBranchHead("https://example.test/repo.git", "main")).rejects.toThrow(/404/);
  });
});

describe("createBranchHeadResolver", () => {
  it("reuses the commit until it's maxAgeMs old, then asks again", async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetch(advertisement({ "refs/heads/main": MAIN }), advertisement({ "refs/heads/main": NEXT }));
    const resolve = createBranchHeadResolver({ repoUrl: "https://example.test/repo.git", branch: "main", maxAgeMs: 1000 });

    expect(await resolve()).toBe(MAIN);
    expect(await resolve()).toBe(MAIN);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(await resolve()).toBe(NEXT);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one request between concurrent callers", async () => {
    const fetchMock = mockFetch(advertisement({ "refs/heads/main": MAIN }));
    const resolve = createBranchHeadResolver({ repoUrl: "https://example.test/repo.git", branch: "main", maxAgeMs: 1000 });
    expect(await Promise.all([resolve(), resolve()])).toEqual([MAIN, MAIN]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the last commit when the repo can't be reached, and throws with none", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(new Error("offline"), advertisement({ "refs/heads/main": MAIN }), new Error("offline"));
    const resolve = createBranchHeadResolver({ repoUrl: "https://example.test/repo.git", branch: "main", maxAgeMs: 1000 });

    await expect(resolve()).rejects.toThrow("offline");
    expect(await resolve()).toBe(MAIN);
    vi.advanceTimersByTime(1000);
    expect(await resolve()).toBe(MAIN);
  });
});
