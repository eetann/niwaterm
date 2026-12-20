// 同じモデル・端末へ複数のクライアント（GUI）が繋いだときの調停。
//
// 最後に利用者が操作したクライアントを「アクティブ」とし、端末の大きさはアクティブなクライアントが
// 伝えたものに合わせる（tmuxの`window-size latest`と同じ考え方）。ほかのクライアントが伝えた大きさは
// 覚えておき、そのクライアントがアクティブになったときに流し直す。端末の複製はサーバーの大きさに従うので、
// アクティブでないクライアントは、はみ出す・余る分を自分の画面で切り詰めて描く。
// 入力はどのクライアントからでもそのまま端末へ書く（調停しない）

/** `model.call`で端末の大きさを伝えるメソッド（packages/core/board.tsの`handleResize`） */
export const RESIZE_METHOD = "handleResize";

export interface Arbiter<T> {
  /** 利用者が`conn`で操作した（端末への入力・リサイズ以外の`model.call`） */
  touch(conn: number): void;
  /**
   * `conn`が伝えたタブ`tabId`の端末の大きさ（`handleResize`の`model.call`の引数）。
   * まだ誰もアクティブでなければ`conn`をアクティブにする
   */
  resize(conn: number, tabId: string, call: T): void;
  disconnected(conn: number): void;
  /** 今アクティブな接続。まだ誰も操作していなければnull */
  active(): number | null;
}

export function createArbiter<T>(applyResize: (call: T) => void): Arbiter<T> {
  let active: number | null = null;
  /** 接続ごとの、タブごとの最後に伝えた大きさ */
  const sizes = new Map<number, Map<string, T>>();

  return {
    touch(conn) {
      if (active === conn) return;
      active = conn;
      for (const call of sizes.get(conn)?.values() ?? []) applyResize(call);
    },
    resize(conn, tabId, call) {
      let byTab = sizes.get(conn);
      if (byTab === undefined) {
        byTab = new Map();
        sizes.set(conn, byTab);
      }
      byTab.set(tabId, call);
      if (active === null) active = conn;
      // アクティブなクライアントが大きさを伝えていないタブ（そのクライアントでは見えていないタブ）は、
      // ほかのクライアントの大きさで動かす。伝えないままだとシェルの起動を待ち続ける
      if (active === conn || !sizes.get(active)?.has(tabId)) applyResize(call);
    },
    disconnected(conn) {
      sizes.delete(conn);
      if (active !== conn) return;
      // 残ったクライアントのうち、最後に大きさを伝え始めたものへ戻す
      active = null;
      const next = [...sizes.keys()].at(-1);
      if (next !== undefined) this.touch(next);
    },
    active: () => active,
  };
}
