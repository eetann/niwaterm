// コア（packages/core/board.ts等）の`TerminalSession`を、サーバーの端末（terminals.ts）で作る。
// サーバーが持つのはPTYと正本だけで、描画・コピーモード・スクロール・マウスはクライアントが手元の複製で
// 行う（ADR 0012）。そのためそれらの操作はここでは何もしない。

import type { HostPlatform } from "../../../packages/core/host-platform";
import { decodePwdReport } from "../../../packages/core/pwd-report";
import { appendCommandArgs, shellCommand } from "../../../packages/core/shell-command";
import type {
  CreateTerminalSession,
  TerminalRenderState,
  TerminalSessionCallbacks,
} from "../../../packages/core/terminal-session";
import { applyWslCdArg } from "../../../packages/core/wsl-cwd";
import type { Terminals } from "./terminals";

/**
 * `runCommandWhenReady`で積んだコマンドを、シェルの準備を待たずに流すまでの上限。
 * 短くしすぎると、起動の遅いシェルではプロンプトが出る前に流してしまう
 */
const INITIAL_COMMAND_TIMEOUT_MS = 5000;
/**
 * WSLのタブの上限。止まっているディストロ（VMごと止まっている場合も）の起動は数十秒かかり、
 * その間wsl.exeは何も出力しないため、通常の上限ではプロンプトが出る前に流してしまう
 */
const WSL_INITIAL_COMMAND_TIMEOUT_MS = 60_000;

export interface SessionHost {
  writeTerminal(id: string, text: string): void;
  writeTerminalBytes(id: string, bytes: number[]): void;
  pasteTerminal(id: string, text: string): void;
  runTerminalCommand(id: string, command: string, timeoutMs: number): void;
  noticeTerminal(id: string, text: string): void;
  setTerminalScrollback(id: string, lines: number): void;
  resizeTerminal(
    id: string,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): void;
  /** `lines`は`CaptureOptions.lines`のJSON（"all"・行数・null） */
  captureTerminal(id: string, lines: string): string;
  log(level: "log" | "error", message: string): void;
}

/** クライアントが結び付ける端末の番号を、コアの描画状態に添えたもの */
export interface ServerTerminalRenderState extends TerminalRenderState {
  terminalId: string;
}

/** セルの寸法がまだ分からないときの仮の値（ピクセル単位の報告に使うだけ） */
const DEFAULT_CELL = { width: 8, height: 18 };

export function createServerSessions(
  host: SessionHost,
  terminals: Terminals,
  platform: HostPlatform,
  /** OSC 52でアプリがクリップボードへ書いた。どのタブからでも同じ先（最後に操作したGUI）へ回す */
  onClipboard?: (text: string) => void,
): CreateTerminalSession {
  return (opts) => {
    const argv = shellCommand(opts.shell, platform);
    const cwd = applyWslCdArg(argv, opts.cwd, platform);
    const timeoutMs =
      argv[0]?.toLowerCase() === "wsl.exe"
        ? WSL_INITIAL_COMMAND_TIMEOUT_MS
        : INITIAL_COMMAND_TIMEOUT_MS;
    appendCommandArgs(argv, opts.command, opts.captureStdoutTo);
    let callbacks: TerminalSessionCallbacks = {
      onOutput: opts.onOutput,
      onExit: opts.onExit,
      onPwdChanged: opts.onPwdChanged,
      onBell: opts.onBell,
      onRunningCommandChanged: opts.onRunningCommandChanged,
    };
    let disposed = false;
    let runningCommand: string | null = null;
    let size = { cols: opts.cols, rows: opts.rows, cell: DEFAULT_CELL };

    const id = terminals.spawn(
      {
        argv,
        cwd,
        env: opts.env,
        cols: opts.cols,
        rows: opts.rows,
        scrollback: opts.maxScrollback,
      },
      (event) => {
        // 閉じた後の終了は、閉じた側が分かっているので伝えない
        if (disposed) return;
        switch (event.type) {
          case "spawnFailed":
            host.log("error", `[terminal] シェルを起動できませんでした: ${event.message}`);
            callbacks.onExit?.(null);
            return;
          case "exit":
            callbacks.onExit?.(event.code);
            return;
          case "bell":
            callbacks.onBell?.();
            return;
          case "clipboard":
            onClipboard?.(event.text);
            return;
          case "pwd": {
            const decoded = decodePwdReport(event.pwd);
            if (decoded !== null) callbacks.onPwdChanged?.(decoded);
            return;
          }
          case "prompt": {
            // コマンド行の付かないC（他のシェル統合が出すもの）は何も変えない
            let next: string | null;
            if (event.kind === "outputStart") {
              if (event.command === "") return;
              next = event.command;
            } else if (event.kind === "promptStart" || event.kind === "commandEnd") {
              next = null;
            } else {
              return;
            }
            if (next === runningCommand) return;
            runningCommand = next;
            callbacks.onRunningCommandChanged?.(next);
            return;
          }
          default:
            return;
        }
      },
    );

    function renderState(): ServerTerminalRenderState {
      return {
        kind: "terminal",
        html: "",
        paletteCss: null,
        cursorX: 0,
        cursorY: 0,
        cursorVisible: false,
        cursorShape: "block",
        viewportPinned: true,
        viewportOffset: 0,
        mouseTracking: false,
        mouseAnyMotion: false,
        mouseShape: "text",
        copyMode: null,
        kittyPlacements: [],
        kittyImages: [],
        renderHeld: false,
        terminalId: id,
      };
    }

    return {
      write(data) {
        if (typeof data === "string") host.writeTerminal(id, data);
        else host.writeTerminalBytes(id, Array.from(data));
      },
      runCommandWhenReady(command) {
        host.runTerminalCommand(id, command, timeoutMs);
      },
      paste(text) {
        host.pasteTerminal(id, text);
      },
      // 以下はクライアントの複製で行う
      mouseEvent() {},
      isCopyMode: () => false,
      enterCopyMode() {},
      exitCopyMode() {},
      handleCopyModeKey: () => false,
      scroll() {},
      scrollToTop() {},
      scrollToBottom() {},
      jumpPrompt: () => false,
      resize(cols, rows, cellWidthPx, cellHeightPx) {
        const changed = cols !== size.cols || rows !== size.rows;
        size = { cols, rows, cell: { width: cellWidthPx, height: cellHeightPx } };
        host.resizeTerminal(id, cols, rows, cellWidthPx, cellHeightPx);
        return changed;
      },
      setCellSize(cellWidthPx, cellHeightPx) {
        size = { ...size, cell: { width: cellWidthPx, height: cellHeightPx } };
        host.resizeTerminal(id, size.cols, size.rows, cellWidthPx, cellHeightPx);
      },
      setMaxScrollback(lines) {
        host.setTerminalScrollback(id, lines);
      },
      renderState,
      dumpText(captureOpts) {
        return host.captureTerminal(id, JSON.stringify(captureOpts?.lines ?? null));
      },
      getRunningCommand: () => runningCommand,
      showNotice(text) {
        if (disposed) return;
        host.noticeTerminal(id, text);
        callbacks.onOutput?.();
      },
      setCallbacks(next) {
        callbacks = next;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        terminals.kill(id);
      },
    };
  };
}
