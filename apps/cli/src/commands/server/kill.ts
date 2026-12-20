import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { resolveStateDir, targetsWindowsFromWsl } from "../../ipc-client";
import { killFromRecord, unixProcessOps, windowsProcessOps } from "../../server-control";

export default define({
  name: "kill",
  description:
    "応答しないサーバーを強制終了し、残ったタブのプロセスも止める（状態は保存しない。普段はserver stopを使う）",
  run: async () => {
    const stateDir = resolveStateDir();
    if (stateDir === null) {
      failAndExit("server killに失敗しました: サーバーの状態ディレクトリが分かりませんでした");
    }
    const ops =
      process.platform === "win32" || targetsWindowsFromWsl()
        ? windowsProcessOps(process.platform !== "win32")
        : unixProcessOps;
    const outcome = await killFromRecord(stateDir, ops);
    if (outcome.kind === "noRecord") {
      console.log(`server is not running (no record in ${stateDir})`);
      return;
    }
    const lines = [
      outcome.serverWasRunning
        ? `killed (pid ${outcome.pid})`
        : `server (pid ${outcome.pid}) was not running; cleaned up what it left`,
    ];
    if (outcome.killedSessions.length > 0) {
      lines.push(`killed processes left in sessions: ${outcome.killedSessions.join(", ")}`);
    }
    for (const line of lines) console.log(line);
  },
});
