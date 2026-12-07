// Find the commit a branch of a git repo points at, over git's "smart HTTP"
// ref advertisement (GET <repo>/info/refs?service=git-upload-pack) - the
// same request `git ls-remote` makes. It isn't the GitHub REST API, so it
// needs no token and isn't held to the API's per-IP rate limit, and it works
// anywhere fetch does (Node and Workers alike).

export class GitBranchHeadError extends Error {
  constructor(message: string){
    super(message);
    this.name = "GitBranchHeadError";
  }
}

// The advertisement is a series of pkt-lines: 4 hex digits of length
// (including those 4), then the payload. "0000" is a flush. Each ref line is
// "<sha> <refname>", the first one followed by "\0<capabilities>".
export function parseGitRefAdvertisement(body: string): Map<string, string> {
  const refs = new Map<string, string>();
  let i = 0;
  while(i + 4 <= body.length){
    const length = Number.parseInt(body.slice(i, i + 4), 16);
    if(Number.isNaN(length)) throw new GitBranchHeadError(`Malformed ref advertisement at offset ${i}`);
    if(length === 0){
      i += 4;
      continue;
    }
    if(length < 4 || i + length > body.length){
      throw new GitBranchHeadError(`Malformed ref advertisement at offset ${i}`);
    }
    const payload = body.slice(i + 4, i + length).replace(/\n$/, "").split("\0")[0];
    i += length;
    const match = /^([0-9a-f]{40}) (\S+)$/.exec(payload);
    if(match) refs.set(match[2], match[1]);
  }
  return refs;
}

// repoUrl is the clone URL (e.g. https://github.com/owner/repo.git).
export async function fetchGitBranchHead(repoUrl: string, branch: string): Promise<string> {
  const url = `${repoUrl.replace(/\/+$/, "")}/info/refs?service=git-upload-pack`;
  const response = await fetch(url, { headers: { "User-Agent": "roster-lock" } });
  if(!response.ok){
    throw new GitBranchHeadError(`${url} answered ${response.status}`);
  }
  const commit = parseGitRefAdvertisement(await response.text()).get(`refs/heads/${branch}`);
  if(!commit) throw new GitBranchHeadError(`${repoUrl} has no branch "${branch}"`);
  return commit;
}

export type BranchHeadResolverOptions = {
  repoUrl: string,
  branch: string,
  // How long a looked-up commit is reused before asking again.
  maxAgeMs: number,
};

// A cached fetchGitBranchHead. Concurrent callers share one request. If the
// repo can't be reached, the last commit found is still returned (with a
// warning); with none found yet, the error is thrown.
export function createBranchHeadResolver({ repoUrl, branch, maxAgeMs }: BranchHeadResolverOptions){
  let cached: { fetchedAt: number, commit: string } | undefined;
  let pending: Promise<string> | undefined;

  return function resolveBranchHead(): Promise<string> {
    if(cached && Date.now() - cached.fetchedAt < maxAgeMs) return Promise.resolve(cached.commit);
    if(pending) return pending;
    pending = fetchGitBranchHead(repoUrl, branch).then(
      (commit) => {
        cached = { fetchedAt: Date.now(), commit };
        return commit;
      },
      (e: Error) => {
        if(!cached) throw e;
        console.warn(`Couldn't refresh ${repoUrl} ${branch}, using the commit from ${new Date(cached.fetchedAt).toISOString()}: ${e.message}`);
        return cached.commit;
      },
    ).finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
