// ブラウザタブ（WebView）からターミナルへフォーカスを戻したとき、IMEの候補が打っている端末のカーソルの下に
// 出るかを、Windows実機で確かめる。E2Eと同じハーネスで隔離したniwatermを起動し、画面の組み立てはniwa CLI、
// クリック・IMEの操作と候補の位置の読み取りはime.ps1で行う。Windows専用（WSLからは mise run check:ime）。
//
// 使い方: bun scripts/ime-check/run.ts
//
// 日本語のIMEを入力方式にしてから流す。流している間はマウスとキーボードを使う（手元で操作しない）

import { join } from "node:path";
import { launchApp, type TestApp } from "../../e2e/harness/app";
import { pickId } from "../../e2e/harness/niwa";
import { waitFor } from "../../e2e/harness/wait";

if (process.platform !== "win32") {
  console.error("Windows上で実行してください（WSLからは mise run check:ime）");
  process.exit(1);
}

const SCRIPT = join(import.meta.dir, "ime.ps1");
const WIDTH = 1400;
const HEIGHT = 900;

// 端末は上下に並べ、候補がウィンドウの上半分と下半分のどちらに出たかで、どちらの端末の位置かを見分ける。
// 上段は左が端末・右がブラウザタブ、下段は端末。クリックはカーソル（各端末の左上）から離れた所を押す
const POINTS = {
  top: `${Math.round(WIDTH * 0.35)},${Math.round(HEIGHT * 0.4)}`,
  browser: `${Math.round(WIDTH * 0.85)},${Math.round(HEIGHT * 0.25)}`,
  bottom: `${Math.round(WIDTH * 0.6)},${Math.round(HEIGHT * 0.9)}`,
} as const;
type Pane = "top" | "bottom";

/** ページ全体が入力欄。どこを押してもWebViewの中の要素にフォーカスが移る */
const PAGE = `<!doctype html><meta charset="utf-8"><title>ime-check</title>
<textarea style="position:fixed;inset:0;width:100%;height:100%;font-size:20px">click here</textarea>`;

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface RoundResult {
  frame: { width: number; height: number };
  predictions: Rect[];
  candidates: Rect[];
}

async function ime(app: TestApp, args: string[]): Promise<string> {
  const proc = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      SCRIPT,
      "-ProcessId",
      String(app.pid),
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`ime.ps1 ${args.join(" ")} が失敗しました\n${stderr}${stdout}`);
  return stdout.trim();
}

/** 候補の窓がどちらの端末の側に出たか。窓の上端がウィンドウの上半分なら上の端末 */
function sideOf(rect: Rect, frameHeight: number): Pane {
  return rect.top < frameHeight / 2 ? "top" : "bottom";
}

function judge(label: string, rects: Rect[], expected: Pane, frameHeight: number): string | null {
  if (rects.length === 0) return `${label}が出ませんでした`;
  const wrong = rects.filter((rect) => sideOf(rect, frameHeight) !== expected);
  if (wrong.length === 0) return null;
  return `${label}が${expected === "top" ? "上" : "下"}の端末ではなく反対側に出ました: ${JSON.stringify(wrong)}`;
}

async function clearLine(app: TestApp, tabId: string): Promise<void> {
  await app.niwa.ok(["tab", "send-keys", "--tab", tabId, "C-c"]);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } }),
});
const app = await launchApp();
let failures = 0;
try {
  const niwa = app.niwa;
  const top = await waitFor(async () => (await niwa.list()).workspaces[0]?.boards[0]?.tabs[0]?.id, {
    message: "最初のタブが見つかりません",
  });
  const tileOf = async (tabId: string) => (await niwa.findTab(tabId))!.tileId;
  const bottom = pickId(
    await niwa.ok(["tile", "split", "--tile", await tileOf(top), "--orientation", "horizontal"]),
    "tab",
  );
  const side = pickId(
    await niwa.ok(["tile", "split", "--tile", await tileOf(top), "--orientation", "vertical"]),
    "tab",
  );
  await niwa.ok([
    "tab",
    "new",
    "--tile",
    await tileOf(side),
    "--url",
    `http://127.0.0.1:${server.port}/`,
  ]);
  for (const tab of [top, bottom]) await niwa.echoAndWait(tab, "ready");

  const size = await ime(app, ["-Action", "prepare", "-Width", `${WIDTH}`, "-Height", `${HEIGHT}`]);
  if (size !== `${WIDTH}x${HEIGHT}`)
    console.warn(`ウィンドウが${WIDTH}x${HEIGHT}になりませんでした（${size}）`);

  const rounds: [Pane, Pane][] = [
    ["top", "bottom"],
    ["bottom", "top"],
    ["top", "top"],
    ["bottom", "bottom"],
  ];
  for (const [from, to] of rounds) {
    const name = `${from} → ブラウザタブ → ${to}`;
    const result = JSON.parse(
      await ime(app, [
        "-Action",
        "round",
        "-From",
        POINTS[from],
        "-Browser",
        POINTS.browser,
        "-To",
        POINTS[to],
      ]),
    ) as RoundResult;
    // ConvertTo-Jsonは要素が1つの配列を配列にしないことがある
    const list = (value: Rect | Rect[] | null) => (value ? [value].flat() : []);
    const problems = [
      judge("予測変換", list(result.predictions), to, result.frame.height),
      judge("変換候補", list(result.candidates), to, result.frame.height),
    ].filter((problem) => problem !== null);
    const tops = (rects: Rect[]) => rects.map((rect) => rect.top).join(",") || "なし";
    const where = `（予測変換の上端 ${tops(list(result.predictions))} / 変換候補の上端 ${tops(list(result.candidates))} / 高さ ${result.frame.height}）`;
    if (problems.length === 0) {
      console.log(`ok   ${name}${where}`);
    } else {
      failures++;
      console.log(`FAIL ${name}${where}`);
      for (const problem of problems) console.log(`     ${problem}`);
    }
    await clearLine(app, to === "top" ? top : bottom);
  }
} finally {
  await app.stop();
  await server.stop(true);
}
process.exit(failures === 0 ? 0 : 1);
