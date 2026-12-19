// 制御チャネル（CONTROL_CHANNEL）に流すJSONのメッセージ。
// 接続の最初にクライアントがhelloを送り、サーバーがwelcomeかrejectで答える。それ以降は
// call/result/errorの呼び出しと、サーバーからのnotifyが流れる

/**
 * プロトコルの版。フレームや制御メッセージの形を互換なく変えたら上げる。
 * サーバーは版が違うクライアントを繋がずにrejectで知らせる
 */
export const PROTOCOL_VERSION = 1;

export interface Hello {
  type: "hello";
  protocol: number;
  /**
   * クライアントが持つlibghostty-vtの版。端末の複製を持たないクライアント（CLIなど）はnull。
   * スナップショットの形式に互換の保証が無いため、複製を持つクライアントはサーバーと揃える（ADR 0012）
   */
  vt: string | null;
  /** ログに出すためのクライアントの名前（`niwa`・`gui`など） */
  client: string;
}

export interface Welcome {
  type: "welcome";
  protocol: number;
  vt: string;
  /** サーバーの版 */
  server: string;
}

export type RejectReason = "protocol" | "vt" | "handshake";

export interface Reject {
  type: "reject";
  reason: RejectReason;
  message: string;
  protocol: number;
  vt: string;
  server: string;
}

export interface Call {
  type: "call";
  /** 呼び出した側が振る番号。答え（result/error）に同じ番号が付く */
  id: number;
  method: string;
  params?: unknown;
}

export interface Result {
  type: "result";
  id: number;
  result: unknown;
}

export interface CallError {
  type: "error";
  id: number;
  error: { message: string };
}

/** サーバーから配る出来事（モデルの変化など）。答えは要らない */
export interface Notify {
  type: "notify";
  method: string;
  params?: unknown;
}

export type ControlMessage = Hello | Welcome | Reject | Call | Result | CallError | Notify;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** JSONとして読めた値を制御メッセージとして確かめる。形が合わなければnull */
export function toControlMessage(value: unknown): ControlMessage | null {
  if (!isRecord(value)) return null;
  switch (value["type"]) {
    case "hello":
      if (
        typeof value["protocol"] === "number" &&
        (typeof value["vt"] === "string" || value["vt"] === null) &&
        typeof value["client"] === "string"
      ) {
        return {
          type: "hello",
          protocol: value["protocol"],
          vt: value["vt"],
          client: value["client"],
        };
      }
      return null;
    case "welcome":
      if (
        typeof value["protocol"] === "number" &&
        typeof value["vt"] === "string" &&
        typeof value["server"] === "string"
      ) {
        return {
          type: "welcome",
          protocol: value["protocol"],
          vt: value["vt"],
          server: value["server"],
        };
      }
      return null;
    case "reject": {
      const reason = value["reason"];
      if (
        (reason === "protocol" || reason === "vt" || reason === "handshake") &&
        typeof value["message"] === "string" &&
        typeof value["protocol"] === "number" &&
        typeof value["vt"] === "string" &&
        typeof value["server"] === "string"
      ) {
        return {
          type: "reject",
          reason,
          message: value["message"],
          protocol: value["protocol"],
          vt: value["vt"],
          server: value["server"],
        };
      }
      return null;
    }
    case "call":
      if (isId(value["id"]) && typeof value["method"] === "string") {
        return { type: "call", id: value["id"], method: value["method"], params: value["params"] };
      }
      return null;
    case "result":
      if (isId(value["id"])) return { type: "result", id: value["id"], result: value["result"] };
      return null;
    case "error": {
      const error = value["error"];
      if (isId(value["id"]) && isRecord(error) && typeof error["message"] === "string") {
        return { type: "error", id: value["id"], error: { message: error["message"] } };
      }
      return null;
    }
    case "notify":
      if (typeof value["method"] === "string") {
        return { type: "notify", method: value["method"], params: value["params"] };
      }
      return null;
    default:
      return null;
  }
}

/** 制御チャネルのペイロード（UTF-8のJSON）を読む。読めない・形が合わなければnull */
export function parseControlMessage(text: string): ControlMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return toControlMessage(value);
}

export function encodeControlMessage(message: ControlMessage): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(message));
}

export function decodeControlMessage(payload: Uint8Array): ControlMessage | null {
  return parseControlMessage(new TextDecoder().decode(payload));
}
