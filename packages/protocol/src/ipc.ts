// CLI（niwa）の要求を制御チャネルで運ぶ`ipc.request`の形。CLIがGUIのソケットへ繋いでくるあいだは、
// クライアントモードのGUIが受けた要求をそのままサーバーへ中継するので、サーバー（答える側）とGUI（中継する側）で
// 形を揃える。リクエスト・応答の中身はGUIのIPCサーバーが受けるHTTPと同じ

/** 制御チャネルの呼び出しの名前 */
export const IPC_REQUEST = "ipc.request";

/** `ipc.request`のparams */
export interface IpcCallParams {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
}

/** `ipc.request`の答え。本文がバイト列なら`bodyBase64`で返す（JSONにバイト列は載らない） */
export type IpcCallResult =
  | { status: number; headers: Record<string, string>; body: string }
  | { status: number; headers: Record<string, string>; bodyBase64: string };

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** サーバー・GUIのQuickJSには`btoa`・`atob`が無いので自前で符号化する */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += BASE64[(n >> 18) & 63];
    out += BASE64[(n >> 12) & 63];
    out += b === undefined ? "=" : BASE64[(n >> 6) & 63];
    out += c === undefined ? "=" : BASE64[n & 63];
  }
  return out;
}

const DECODE = new Map([...BASE64].map((ch, i) => [ch, i]));

export function decodeBase64(text: string): Uint8Array {
  const digits = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((digits.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const ch of digits) {
    const digit = DECODE.get(ch);
    if (digit === undefined) throw new Error(`not base64: ${JSON.stringify(ch)}`);
    value = ((value << 6) | digit) & 0xfff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (value >> bits) & 255;
      index += 1;
    }
  }
  return out;
}

/** `ipc.request`の答えの本文 */
export function ipcCallBody(result: IpcCallResult): string | Uint8Array {
  return "bodyBase64" in result ? decodeBase64(result.bodyBase64) : result.body;
}
