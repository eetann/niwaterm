// niwatermのウィンドウ（GUI）と、タブのプロセスを持つサーバーの関係の設定

/**
 * niwatermを閉じたときのサーバーの扱い。"stop"はサーバーも止め、タブのプロセスも終わる。
 * "keep"はサーバーを残し、次に起動したniwatermが同じタブへ繋ぎ直す。"ask"は閉じるたびに聞く
 */
export type ServerOnGuiClose = "ask" | "stop" | "keep";

export interface ServerConfig {
  /**
   * niwatermを閉じたとき（メインウィンドウを閉じる・終了のキー）に、サーバーを止めるか残すか。既定は"ask"。
   * 例: "keep"
   */
  onGuiClose?: ServerOnGuiClose;
}

export interface ResolvedServerConfig {
  onGuiClose: ServerOnGuiClose;
}

export const defaultServerConfig: ResolvedServerConfig = {
  onGuiClose: "ask",
};

export function isServerOnGuiClose(value: unknown): value is ServerOnGuiClose {
  return value === "ask" || value === "stop" || value === "keep";
}
