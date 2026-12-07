import { createServer } from "http";
import { AddressInfo } from "net";

function pktLine(payload: string){
  return (payload.length + 4).toString(16).padStart(4, "0") + payload;
}

// Answers git's ref advertisement (GET <repo>/info/refs?service=git-upload-pack)
// with main pointing at `mainCommit`, so a relay set to follow main
// (PLUGIN_MANIFEST_COMMIT=main) can be pointed here instead of GitHub.
export async function startFakeGitRepo(mainCommit: string): Promise<{ repoUrl: string, close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.url !== "/repo.git/info/refs?service=git-upload-pack") {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/x-git-upload-pack-advertisement" });
    res.end(
      pktLine("# service=git-upload-pack\n") + "0000"
      + pktLine(`${mainCommit} HEAD\0symref=HEAD:refs/heads/main\n`)
      + pktLine(`${mainCommit} refs/heads/main\n`)
      + "0000",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    repoUrl: `http://127.0.0.1:${port}/repo.git`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
