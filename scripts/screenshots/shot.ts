// シーンの型と、シーンから使う操作（ウィンドウ・タブ）をまとめる。

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestApp, TestConfig } from "../../e2e/harness/app";
import { pickId } from "../../e2e/harness/niwa";
import { waitFor } from "../../e2e/harness/wait";
import { appearance, phases } from "./theme";

/** タブで開くWSL */
export interface Wsl {
  distro: string;
  /** WSL側のこのリポジトリのパス */
  cwd: string;
}

export interface SceneContext {
  wsl: Wsl;
}

/** 1回の起動で撮る画像。同じ画面から切り抜き違いで何枚か撮れる */
export interface SceneOutput {
  /** 書き出し先（リポジトリからの相対パス） */
  path: string;
  /** ウィンドウの枠の左上からの切り抜き（物理ピクセル） */
  crop?: { x: number; y: number; width: number; height: number };
  /** 写真（assets/hero-background.jpg）を画面上でウィンドウの後ろに敷き、周りの余白ごと撮る */
  background?: boolean;
  /** この画像を撮る直前に画面を変える */
  before?: (shot: Shot) => Promise<void>;
}

export interface Scene {
  name: string;
  /** ウィンドウの見た目の枠の大きさ（物理ピクセル） */
  width: number;
  height: number;
  config(ctx: SceneContext): TestConfig;
  /** 設定ファイルの先頭に置く文（`import`） */
  prelude?: string;
  /** 画面を組み立てる。終わった時点の画面を撮る */
  setup(shot: Shot): Promise<void>;
  outputs: SceneOutput[];
}

export interface WindowControl {
  prepare(width: number, height: number): Promise<void>;
  click(x: number, y: number): Promise<void>;
  /** 空白区切りで順に押す（`ctrl+b f`） */
  keys(keys: string): Promise<void>;
  capture(path: string, options?: Pick<SceneOutput, "crop" | "background">): Promise<void>;
}

export interface Shot {
  app: TestApp;
  wsl: Wsl;
  window: WindowControl;
  /** 最初のワークスペースの最初のBoardにある最初のタブ。シェルが起動してリポジトリへ移った状態で返す */
  firstTab(): Promise<string>;
  /** WSLのシェルのプロンプトが出るまで待つ */
  waitForPrompt(tabId: string): Promise<void>;
  /** タブへ1行打ち込む */
  type(tabId: string, line: string): Promise<void>;
  /** 画面に文字列が出るまで待つ */
  waitFor(tabId: string, text: string | RegExp, timeoutMs?: number): Promise<void>;
  /** タイルを分割し、新しいタブのIDを返す。verticalは左右、horizontalは上下に並べる */
  split(tileId: string, orientation: "vertical" | "horizontal"): Promise<string>;
  /** タブが属するタイルのID */
  tileOf(tabId: string): Promise<string>;
  /** fixtures/のファイルをWSL側から指すパス */
  fixture(name: string): string;
  sleep(ms: number): Promise<void>;
}

const WINDOW_SCRIPT = join(import.meta.dir, "window.ps1");
/** heroの背景。Unsplash License（https://unsplash.com/photos/jADSDvEZJpM、撮影: Marwan Abdalah） */
const BACKGROUND = join(import.meta.dir, "assets", "hero-background.jpg");
const BACKGROUND_URL =
  "https://images.unsplash.com/photo-1772424131868-6b9f154b59ce?fm=jpg&q=85&w=2400";

/** 写真はリポジトリに含めない（.gitignore）。無ければ取ってくる */
async function ensureBackground(): Promise<void> {
  if (existsSync(BACKGROUND)) return;
  const response = await fetch(BACKGROUND_URL);
  if (!response.ok)
    throw new Error(`背景の写真を取得できませんでした（${response.status}）: ${BACKGROUND_URL}`);
  mkdirSync(dirname(BACKGROUND), { recursive: true });
  await Bun.write(BACKGROUND, response);
}

function windowControl(app: TestApp): WindowControl {
  const run = async (args: string[]) => {
    const proc = Bun.spawn(
      [
        "powershell.exe",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        WINDOW_SCRIPT,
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
    if (code !== 0)
      throw new Error(`window.ps1 ${args.join(" ")} が失敗しました\n${stderr}${stdout}`);
    return stdout.trim();
  };
  return {
    prepare: async (width, height) => {
      const size = await run([
        "-Action",
        "prepare",
        "-Width",
        String(width),
        "-Height",
        String(height),
      ]);
      if (size !== `${width}x${height}`) {
        console.warn(`  ウィンドウが${width}x${height}になりませんでした（${size}）`);
      }
    },
    click: async (x, y) => {
      await run(["-Action", "click", "-X", String(x), "-Y", String(y)]);
    },
    keys: async (keys) => {
      await run(["-Action", "keys", "-Keys", keys]);
    },
    capture: async (path, options = {}) => {
      const { crop, background } = options;
      const args = ["-Action", "capture", "-Out", path];
      if (background) {
        await ensureBackground();
        args.push("-Background", BACKGROUND);
      }
      if (crop) args.push("-Crop", `${crop.x},${crop.y},${crop.width},${crop.height}`);
      await run(args);
    },
  };
}

export function createShot(app: TestApp, wsl: Wsl, _scene: Scene): Shot {
  const niwa = app.niwa;
  let firstTabReady: string | undefined;
  const shot: Shot = {
    app,
    wsl,
    window: windowControl(app),
    firstTab: async () => {
      if (firstTabReady) return firstTabReady;
      const tab = await waitFor(
        async () => (await niwa.list()).workspaces[0]?.boards[0]?.tabs[0]?.id,
        { message: "最初のタブが見つかりません" },
      );
      // 起動時の最初のタブはシェルの設定（--cd）によらずホームで開くので、リポジトリへ移る。
      // 分割で作ったタブは元のタブの作業ディレクトリを継ぐ
      await shot.waitForPrompt(tab);
      await niwa.sendLine(tab, `cd ${wsl.cwd} && clear`);
      await shot.waitForPrompt(tab);
      firstTabReady = tab;
      return tab;
    },
    // プロンプトの見た目は利用者の設定次第なので、行頭の記号では待たずに画面が落ち着くのを待つ
    waitForPrompt: async (tabId) => {
      let last = "";
      let stable = 0;
      await waitFor(
        async () => {
          const text = (await niwa.capture(tabId)).trim();
          stable = text !== "" && text === last ? stable + 1 : 0;
          last = text;
          return stable >= 5;
        },
        { timeoutMs: 60_000, intervalMs: 200, message: `${tabId}のシェルが起動しませんでした` },
      );
    },
    type: async (tabId, line) => {
      await niwa.sendLine(tabId, line);
    },
    waitFor: async (tabId, text, timeoutMs = 30_000) => {
      await niwa.waitForCapture(tabId, text, { timeoutMs });
    },
    split: async (tileId, orientation) => {
      const args = ["tile", "split", "--tile", tileId, "--orientation", orientation];
      return pickId(await niwa.ok(args), "tab");
    },
    tileOf: async (tabId) => {
      const tab = await niwa.findTab(tabId);
      if (!tab) throw new Error(`${tabId}が見つかりません`);
      return tab.tileId;
    },
    fixture: (name) => `${wsl.cwd}/scripts/screenshots/fixtures/${name}`,
    sleep: (ms) => Bun.sleep(ms),
  };
  return shot;
}

/** 全シーンで共通の設定。タブはWSLのシェルで開く */
export function baseConfig(ctx: SceneContext, extra: TestConfig = {}): TestConfig {
  return {
    ...extra,
    appearance: { ...appearance, ...(extra["appearance"] as object) },
    board: { phases, ...(extra["board"] as object) },
    shell: {
      default: `wsl.exe -d ${ctx.wsl.distro} --cd ${ctx.wsl.cwd}`,
      ...(extra["shell"] as object),
    },
  };
}
