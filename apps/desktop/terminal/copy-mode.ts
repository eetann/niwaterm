// セッション1つのvi風コピーモード。状態と移動はコアのcopy-mode.tsの純粋関数が持ち、ここは
// 「行の文字を用意する」「ビューポートを追従させる」「カーソルと選択をRust側に描かせる」を担う
// （Electrobun版のsrc/bun/terminal-session.tsと同じ分け方）。

import type { TermSession } from "niwaterm-native";
import {
  applyCopyModeKey,
  clampCopyModeCursor,
  copyModeRange,
  type CopyModeContext,
  type CopyModeInitialSelection,
  type CopyModeKeyPress,
  type CopyModeMatch,
  type CopyModeSearch,
  type CopyModeState,
  createCopyModeState,
  firstNonBlankColumn,
  isCaseSensitiveQuery,
  pickCopyModeMatch,
  selectCopyModeRange,
  viewportOffsetForCursor,
} from "../../../src/core/copy-mode";

/** 画面に出すコピーモードの様子 */
export interface CopyModeStatus {
  /** 検索文字列の入力中のプロンプト（"/foo"）。入力中でなければnull */
  searchPrompt: string | null;
  /** 「見つかりません」などの一時的な知らせ。次のキーで消える */
  message: string | null;
}

export interface CopyMode {
  active(): boolean;
  enter(selection?: CopyModeInitialSelection): void;
  exit(): void;
  handleKey(press: CopyModeKeyPress): boolean;
  /** 出力が来た。ビューポートを固定した行へ戻す */
  onOutput(): void;
  status(): CopyModeStatus | null;
}

export interface CopyModeHost {
  writeClipboard(text: string): void;
  /** 状態が変わった（画面のコピーモードの表示を描き直す） */
  onChange(): void;
}

interface Match {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export function createCopyMode(native: TermSession, host: CopyModeHost): CopyMode {
  let state: CopyModeState | null = null;
  // ビューポートを固定する行。固定しないと、閲覧中に出力が来るたび画面が流れてしまう
  let offset = 0;
  let message: string | null = null;

  const cols = () => native.size()[0] ?? 80;

  /** 行の文字を、ビューポートの上下1行ぶん余分に含めて用意する（j/kで端を越えた直後に要る） */
  function context(): CopyModeContext {
    const [total = 0, top = 0, len = 0] = native.history();
    const viewportRows = Math.max(len, 1);
    const totalRows = Math.max(total, viewportRows);
    const firstLineRow = Math.max(top - 1, 0);
    const lastLineRow = Math.min(top + viewportRows, totalRows - 1);
    const expected = lastLineRow - firstLineRow + 1;
    const dumped = native.textRange(
      0,
      firstLineRow,
      Math.max(cols() - 1, 0),
      lastLineRow,
      false,
      false,
    );
    const lines = dumped === "" ? [] : dumped.split("\n");
    while (lines.length < expected) lines.push("");
    return {
      cols: cols(),
      viewportRows,
      viewportOffset: top,
      totalRows,
      firstLineRow,
      lines: lines.slice(0, expected),
    };
  }

  /** カーソルがビューポートの外へ出ていたらスクロールし、新しい行の文字で桁を揃え直す */
  function sync(next: CopyModeState): CopyModeState {
    const ctx = context();
    const want = viewportOffsetForCursor(next, ctx);
    if (want === ctx.viewportOffset) {
      offset = ctx.viewportOffset;
      return clampCopyModeCursor(next, ctx);
    }
    native.scrollToRow(want);
    const moved = context();
    offset = moved.viewportOffset;
    return clampCopyModeCursor(next, moved);
  }

  function show(): void {
    if (!state) {
      native.setCopyMode(null);
    } else {
      const range = copyModeRange(state, cols());
      // 入力中は打ちかけの文字列で先に光らせ、確定後は直前の検索（n/Nで繰り返す分）を光らせ続ける
      const query = state.searchInput?.query || state.lastSearch?.query || "";
      const accept = exactCaseFilter(query);
      const matches =
        query === ""
          ? []
          : (native.search(query, "viewport") as Match[]).filter((m) => !accept || accept(m));
      native.setCopyMode({
        cursor: state.cursor,
        matches,
        range: range
          ? {
              start: range.mode === "line" ? { x: 0, y: range.start.y } : range.start,
              end:
                range.mode === "line" ? { x: Math.max(cols() - 1, 0), y: range.end.y } : range.end,
            }
          : null,
      });
    }
    host.onChange();
  }

  /** smartcaseのクエリ（大文字を含む）なら、一致の文字列が大文字小文字まで揃っているものだけ通す */
  function exactCaseFilter(query: string): ((m: CopyModeMatch) => boolean) | undefined {
    if (!isCaseSensitiveQuery(query)) return undefined;
    return (m) => native.textRange(m.start.x, m.start.y, m.end.x, m.end.y, true, false) === query;
  }

  /** 画面全体からカーソルの次の一致へ移す。端まで行ったら反対の端から探す */
  function search(from: CopyModeState, s: CopyModeSearch): CopyModeState | null {
    const matches = native.search(s.query, "all") as Match[];
    const match = pickCopyModeMatch({
      matches,
      from: from.cursor,
      direction: s.direction,
      accept: exactCaseFilter(s.query),
    });
    if (!match) return null;
    return { ...from, cursor: { ...match.start }, desiredX: match.start.x };
  }

  /** 前後のプロンプトのコマンド行。起点が同じブロックの中なら、その先のプロンプトから探し直す */
  function findPromptFrom(fromY: number, direction: "up" | "down") {
    let from = fromY;
    for (let i = 0; i < 3; i++) {
      const found = native.findPrompt(from, direction) as { row: number; inputRow: number } | null;
      if (found === null) return null;
      if (direction === "up" ? found.inputRow < fromY : found.inputRow > fromY) return found;
      from = found.row;
    }
    return null;
  }

  function exit(): void {
    if (!state) return;
    state = null;
    message = null;
    native.scrollToBottom();
    show();
  }

  return {
    active: () => state !== null,
    enter(selection) {
      if (!state) {
        const [, top = 0] = native.history();
        const [x = 0, y = 0] = native.cursor();
        offset = top;
        state = createCopyModeState({ x, y });
      } else if (!selection) {
        return;
      }
      if (selection) state = selectCopyModeRange(state, selection);
      state = sync(state);
      show();
    },
    exit,
    handleKey(press) {
      if (!state) return false;
      const result = applyCopyModeKey(state, press.key, context(), press.keymap);
      if (!result.handled) return false;
      message = null;
      const effect = result.effect;
      switch (effect.type) {
        case "yank": {
          const { start, end, mode } = effect.range;
          // 折り返した長い行は1行で取り出し、行末を埋める空白は落とす
          const text = native
            .textRange(
              start.x,
              start.y,
              mode === "line" ? Math.max(cols() - 1, 0) : end.x,
              end.y,
              true,
              true,
            )
            .replace(/\n+$/u, "");
          if (text !== "") host.writeClipboard(text);
          exit();
          return true;
        }
        case "search": {
          const found = search(result.state, effect.search);
          if (!found) message = `見つかりません: ${effect.search.query}`;
          state = sync(found ?? result.state);
          break;
        }
        case "jumpPrompt": {
          const found = findPromptFrom(result.state.cursor.y, effect.direction);
          if (found === null) {
            message = "これ以上プロンプトがありません";
            state = sync(result.state);
            break;
          }
          const line = native.textRange(
            0,
            found.inputRow,
            Math.max(cols() - 1, 0),
            found.inputRow,
            false,
            false,
          );
          const x = firstNonBlankColumn(line);
          state = sync({ ...result.state, cursor: { x, y: found.inputRow }, desiredX: x });
          break;
        }
        case "exit":
          exit();
          return true;
        case "custom":
          state = sync(result.state);
          press.runHandler(effect.handlerId);
          break;
        default:
          state = sync(result.state);
      }
      show();
      return true;
    },
    onOutput() {
      if (state) native.scrollToRow(offset);
    },
    status() {
      if (!state) return null;
      const input = state.searchInput;
      return {
        searchPrompt: input ? `${input.direction === "forward" ? "/" : "?"}${input.query}` : null,
        message,
      };
    },
  };
}
