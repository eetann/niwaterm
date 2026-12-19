// コア（packages/core/board.ts等）の`TerminalSession`を、Rust拡張の`TermSession`で作る。
// PTYとエミュレータはRust側が持ち、ここは出力の待ち受けと、コアへの通知の受け渡しだけをする。
// 描画は`TerminalPane`が`TermSession.id()`で同じセッションを引いて行う。

import { Clipboard, signal } from "nsh";
import { TermSession } from "niwaterm-native";
import { decodePwdReport } from "../../../packages/core/pwd-report";
import { appendCommandArgs, shellCommand } from "../../../packages/core/shell-command";
import type {
  TerminalRenderState,
  TerminalSession,
  TerminalSessionCallbacks,
  TerminalSessionOptions,
} from "../../../packages/core/terminal-session";
import { applyWslCdArg } from "../../../packages/core/wsl-cwd";
import { hostPlatform } from "../host-platform";
import type { AttachedTerminal } from "../server/server-client";
import { copyToClipboard } from "./clipboard";
import { type CopyModeStatus, createCopyMode } from "./copy-mode";

/**
 * runCommandWhenReadyで積んだコマンドを流すまでの、PTY出力が途切れてからの静穏時間。
 * シェルの初期化出力は数回に分かれて届くため、最初の1回ではなく「出力が落ち着いた」時点を待つ
 */
const INITIAL_COMMAND_QUIET_MS = 150;
/**
 * 出力が全く来ない・出力が続き続けるシェルでも必ず流すための上限。
 * 短くしすぎると、起動の遅いシェルではプロンプト表示前に流してしまう
 */
const INITIAL_COMMAND_TIMEOUT_MS = 5000;
/**
 * WSLのタブの上限。止まっているディストロ（VMごと止まっている場合も）の起動は数十秒かかり、
 * その間wsl.exeは何も出力しないため、通常の上限ではプロンプトが出る前に流してしまう
 */
const WSL_INITIAL_COMMAND_TIMEOUT_MS = 60_000;
/**
 * 静穏後もbracketed paste（DEC 2004）が無効なままのときに、有効化を待ち直す上限。
 * シェルはこれを行編集の開始時に有効化するため、有効＝コマンドを受け取れる状態という合図になる。
 * bracketed pasteを使わないシェル（PowerShell等）ではこの時間を待ち切ってから素の入力として送る
 */
const BRACKETED_PASTE_WAIT_MS = 1000;
const BRACKETED_PASTE_RECHECK_MS = 50;

/** 描画部品が引くセッションの番号を、コアの描画状態に添えたもの */
export interface NshTerminalRenderState extends TerminalRenderState {
  sessionId: number;
}

type PumpEvent =
  | { type: "bell" }
  | { type: "title"; title: string }
  | { type: "pwd"; raw: string }
  | { type: "clipboard"; text: string }
  | { type: "prompt"; kind: "promptStart" | "commandEnd" | "outputStart"; command: string }
  | { type: "renderHold" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 動いているセッション。描画部品の外（キーバインドのコピー）から選択範囲を引くため */
const liveSessions = new Map<number, TermSession>();

/** 端末の既定の色（`#rrggbb`）。設定の`appearance`から作る */
export interface TerminalColors {
  foreground: string;
  background: string;
  cursor: string;
  ansiColors: readonly string[];
  /** 選択範囲を塗る色。`#rrggbb`でなければ前景色で塗る */
  selection?: string;
  /** コピーモードの検索に一致した箇所を塗る色。`#rrggbb`でなければカーソルの色で塗る */
  searchHit?: string;
}

let terminalColors: TerminalColors | null = null;

function applyColors(native: TermSession, colors: TerminalColors): void {
  try {
    native.setColors({ ...colors, ansiColors: [...colors.ansiColors] });
  } catch (err) {
    console.error(`[terminal] 端末の配色を反映できませんでした: ${String(err)}`);
  }
}

/** 動いている全セッションと、これから作るセッションの既定の色を変える */
export function setTerminalColors(colors: TerminalColors): void {
  terminalColors = colors;
  for (const native of liveSessions.values()) applyColors(native, colors);
}

/** セッション`sessionId`で選択中の文字。選択が無い・セッションが無ければnull */
export function selectedTextOf(sessionId: number): string | null {
  return liveSessions.get(sessionId)?.selectedText() ?? null;
}

/** コピーモード中のセッションと、その様子。描画部品がカーソル以外の表示（プロンプト・知らせ）に使う */
export const copyModeStatuses = signal<Readonly<Record<number, CopyModeStatus>>>({});

function setCopyModeStatus(sessionId: number, status: CopyModeStatus | null): void {
  const next = { ...copyModeStatuses() };
  if (status === null) delete next[sessionId];
  else next[sessionId] = status;
  copyModeStatuses.set(next);
}

/** セッション`sessionId`の選択範囲（履歴座標）。選択が無い・矩形選択ならnull */
export function selectionRangeOf(
  sessionId: number,
): { start: { x: number; y: number }; end: { x: number; y: number } } | null {
  const range = liveSessions.get(sessionId)?.selectionRange();
  return (range ?? null) as {
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null;
}

/** セッション`sessionId`の行数。セッションが無ければnull */
export function rowsOf(sessionId: number): number | null {
  return liveSessions.get(sessionId)?.size()[1] ?? null;
}

export interface NshSessionHost {
  /** OSC 52でアプリが書いた文字。省略時はOSのクリップボードへ書く */
  writeClipboard?(text: string): void;
  /** コピーモードでyankした文字。省略時はコピー完了バッジを出して写す */
  copy?(text: string): void;
}

const defaultHost: NshSessionHost = {
  writeClipboard: (text) => void Clipboard.writeText(text),
  copy: copyToClipboard,
};

/** 手元のPTYでシェルを起動する */
export function createNshSession(
  opts: TerminalSessionOptions,
  host: NshSessionHost = defaultHost,
): TerminalSession {
  const argv = shellCommand(opts.shell, hostPlatform());
  const cwd = applyWslCdArg(argv, opts.cwd, hostPlatform());
  const initialCommandTimeoutMs =
    argv[0]?.toLowerCase() === "wsl.exe"
      ? WSL_INITIAL_COMMAND_TIMEOUT_MS
      : INITIAL_COMMAND_TIMEOUT_MS;
  appendCommandArgs(argv, opts.command, opts.captureStdoutTo);
  const native = new TermSession({
    argv,
    cols: opts.cols,
    rows: opts.rows,
    cwd,
    env: opts.env,
    maxScrollback: opts.maxScrollback,
  });
  return wrapNative(native, opts, host, {
    initialCommandTimeoutMs,
    close: () => native.close(),
  });
}

/**
 * サーバーの端末へattachした複製を、コアの`TerminalSession`として扱う（ADR 0012）。描画・選択・
 * コピーモードは手元の複製で動き、入力はサーバーへ送る。閉じるとサーバーから外す（シェルは止めない）。
 *
 * 複製の桁数・行数はサーバーの正本に従うので、`resize`はセルの寸法だけを変えてfalseを返す。
 * 大きさはサーバーのモデルへ伝える（モデルが正本の端末の大きさを変え、それがストリームで届く）
 */
export function createReplicaSession(
  attached: AttachedTerminal,
  callbacks: TerminalSessionCallbacks,
  host: NshSessionHost = defaultHost,
): TerminalSession {
  return wrapNative(attached.native, callbacks, host, {
    initialCommandTimeoutMs: INITIAL_COMMAND_TIMEOUT_MS,
    close: () => attached.detach(),
  });
}

interface NativeBehavior {
  initialCommandTimeoutMs: number;
  /** 閉じる（PTYならシェルを止め、複製ならサーバーから外す） */
  close(): void;
}

function wrapNative(
  native: TermSession,
  opts: TerminalSessionCallbacks,
  host: NshSessionHost,
  { initialCommandTimeoutMs, close }: NativeBehavior,
): TerminalSession {
  const sessionId = native.id();
  liveSessions.set(sessionId, native);
  if (terminalColors) applyColors(native, terminalColors);
  let callbacks: TerminalSessionCallbacks = {
    onOutput: opts.onOutput,
    onExit: opts.onExit,
    onPwdChanged: opts.onPwdChanged,
    onBell: opts.onBell,
    onRunningCommandChanged: opts.onRunningCommandChanged,
  };
  let disposed = false;
  let runningCommand: string | null = null;
  let pendingInitialCommands: string[] = [];
  let initialCommandFlushed = false;
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let deadline: ReturnType<typeof setTimeout> | null = null;
  let bracketedWaitSince: number | null = null;
  const copyMode = createCopyMode(native, {
    writeClipboard: (text) => host.copy?.(text),
    onChange: () => setCopyModeStatus(sessionId, copyMode.status()),
  });

  function handle(event: PumpEvent): void {
    switch (event.type) {
      case "bell":
        callbacks.onBell?.();
        return;
      case "pwd": {
        const cwd = decodePwdReport(event.raw);
        if (cwd !== null) callbacks.onPwdChanged?.(cwd);
        return;
      }
      case "clipboard":
        host.writeClipboard?.(event.text);
        return;
      case "prompt": {
        // コマンド行の付かないC（他のシェル統合が出すもの）は何も変えない
        let next: string | null;
        if (event.kind === "outputStart") {
          if (event.command === "") return;
          next = event.command;
        } else {
          next = null;
        }
        if (next === runningCommand) return;
        runningCommand = next;
        callbacks.onRunningCommandChanged?.(next);
        return;
      }
      default:
        return;
    }
  }

  async function pump(): Promise<void> {
    while (!disposed) {
      const result = await native.pump();
      if (disposed || !isRecord(result)) return;
      const events = Array.isArray(result["events"]) ? (result["events"] as PumpEvent[]) : [];
      for (const event of events) handle(event);
      if (pendingInitialCommands.length > 0) scheduleInitialCommandFlush();
      copyMode.onOutput();
      callbacks.onOutput?.();
      if ("exit" in result) {
        const code = result["exit"];
        callbacks.onExit?.(typeof code === "number" ? code : null);
        return;
      }
    }
  }
  void pump();

  function runCommand(command: string): void {
    // 1行ずつ「ペースト＋Enter」で送る。行編集のフックが文字ごとに走らず、長いコマンドも一気に入る
    for (const line of command.split("\n")) {
      native.paste(line);
      native.write("\r");
    }
  }

  function clearInitialCommandTimers(): void {
    if (quietTimer !== null) clearTimeout(quietTimer);
    if (deadline !== null) clearTimeout(deadline);
    quietTimer = null;
    deadline = null;
  }

  function flushInitialCommands(): void {
    clearInitialCommandTimers();
    initialCommandFlushed = true;
    const commands = pendingInitialCommands;
    pendingInitialCommands = [];
    if (disposed) return;
    for (const command of commands) runCommand(command);
  }

  function onQuiet(): void {
    if (!native.bracketedPaste()) {
      bracketedWaitSince ??= Date.now();
      if (Date.now() - bracketedWaitSince < BRACKETED_PASTE_WAIT_MS) {
        quietTimer = setTimeout(onQuiet, BRACKETED_PASTE_RECHECK_MS);
        return;
      }
    }
    flushInitialCommands();
  }

  function scheduleInitialCommandFlush(): void {
    if (quietTimer !== null) clearTimeout(quietTimer);
    bracketedWaitSince = null;
    quietTimer = setTimeout(onQuiet, INITIAL_COMMAND_QUIET_MS);
  }

  function renderState(): NshTerminalRenderState {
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
      sessionId,
    };
  }

  return {
    write(data) {
      native.write(typeof data === "string" ? data : new TextDecoder().decode(data));
    },
    runCommandWhenReady(command) {
      if (initialCommandFlushed) {
        runCommand(command);
        return;
      }
      pendingInitialCommands.push(command);
      deadline ??= setTimeout(flushInitialCommands, initialCommandTimeoutMs);
    },
    paste(text) {
      native.paste(text);
    },
    // マウスはTerminalPaneがセッションへ直接送る
    mouseEvent() {},
    isCopyMode: () => copyMode.active(),
    enterCopyMode: (selection) => copyMode.enter(selection),
    exitCopyMode: () => copyMode.exit(),
    handleCopyModeKey: (press) => copyMode.handleKey(press),
    resize(cols, rows, cellWidthPx, cellHeightPx) {
      return native.resize(cols, rows, cellWidthPx, cellHeightPx);
    },
    setCellSize(cellWidthPx, cellHeightPx) {
      const [cols, rows] = native.size();
      if (cols !== undefined && rows !== undefined) {
        native.resize(cols, rows, cellWidthPx, cellHeightPx);
      }
    },
    setMaxScrollback(lines) {
      native.setMaxScrollback(lines);
    },
    scroll(deltaLines) {
      native.scroll(deltaLines);
    },
    scrollToTop() {
      native.scrollToTop();
    },
    scrollToBottom() {
      native.scrollToBottom();
    },
    // 見つかったブロックの1行目をビューポートの先頭にする（そのコマンドの出力を上から読めるため）
    jumpPrompt(direction) {
      const [total = 0, top = 0, len = 0] = native.history();
      const found = native.findPrompt(top, direction) as { row: number } | null;
      if (found === null) return false;
      native.scrollToRow(Math.min(found.row, Math.max(total - len, 0)));
      return native.history()[1] !== top;
    },
    renderState,
    dumpText(captureOpts) {
      return native.dumpText(captureOpts?.lines ?? null);
    },
    getRunningCommand: () => runningCommand,
    showNotice(text) {
      if (disposed) return;
      native.showNotice(text);
      callbacks.onOutput?.();
    },
    setCallbacks(next) {
      callbacks = next;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInitialCommandTimers();
      liveSessions.delete(sessionId);
      setCopyModeStatus(sessionId, null);
      close();
    },
  };
}
