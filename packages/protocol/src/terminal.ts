// 端末のストリーム（チャネル1以降）のペイロード。1バイト目が種類で、整数はビッグエンディアン。
// クライアントは`terminal.attach`の呼び出しで、使うチャネル番号と端末を結び付ける。
//
// サーバーは、attach・送り直しのたびにスナップショット（libghostty-vtのsnapshot.hの形式）を送り、
// その後はPTYの出力を通し番号付きで流す（ADR 0012）。通し番号は端末が起動してからの出力のバイト位置で、
// スナップショットは「その位置までの出力を流し込んだ状態」を表す。
// Rust側（packages/protocol/rust/src/stream.rs）と同じ形式で、test-vectors.jsonを両方のテストが読む

/** サーバーからクライアントへ送る種類 */
export const ServerStreamKind = {
  /** スナップショットの始まり。続く`snapshotData`を`length`バイトぶん繋げたものが1つのスナップショット */
  snapshotBegin: 1,
  snapshotData: 2,
  output: 3,
  /** シェルが終わった。以降このチャネルには何も来ない */
  exit: 4,
  /**
   * 端末の大きさが変わった。`seq`より前の出力は前の大きさで、`seq`から先は新しい大きさで解釈する。
   * 複製は出力の並びのこの位置で大きさを変える。先に変えると、前の大きさで出た出力を新しい大きさへ流し込んで食い違う
   */
  resize: 5,
} as const;

/** クライアントからサーバーへ送る種類 */
export const ClientStreamKind = {
  /** PTYへ書くバイト列（キー入力・貼り付け） */
  input: 1,
  /** 複製を合わせ直したいので、スナップショットを送り直してもらう（通し番号が飛んだときなど） */
  resync: 2,
} as const;

export type ServerStreamMessage =
  | { kind: "snapshotBegin"; seq: number; length: number }
  | { kind: "snapshotData"; data: Uint8Array }
  | { kind: "output"; seq: number; data: Uint8Array }
  /** 終了コードを持たずに終わった（シグナルなど）ときはnull */
  | { kind: "exit"; code: number | null }
  | { kind: "resize"; seq: number; cols: number; rows: number };

export type ClientStreamMessage = { kind: "input"; data: Uint8Array } | { kind: "resync" };

function readU64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`u64 is too large for a number: ${value}`);
  }
  return Number(value);
}

function header(kind: number, size: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + size + body.length);
  out[0] = kind;
  out.set(body, 1 + size);
  return out;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function needs(payload: Uint8Array, length: number, kind: string): void {
  if (payload.length < length) {
    throw new RangeError(`${kind} payload is too short: ${payload.length} bytes`);
  }
}

export function encodeServerStream(message: ServerStreamMessage): Uint8Array {
  switch (message.kind) {
    case "snapshotBegin": {
      const out = header(ServerStreamKind.snapshotBegin, 16, new Uint8Array());
      view(out).setBigUint64(1, BigInt(message.seq));
      view(out).setBigUint64(9, BigInt(message.length));
      return out;
    }
    case "snapshotData":
      return header(ServerStreamKind.snapshotData, 0, message.data);
    case "output": {
      const out = header(ServerStreamKind.output, 8, message.data);
      view(out).setBigUint64(1, BigInt(message.seq));
      return out;
    }
    case "exit": {
      const out = header(ServerStreamKind.exit, 5, new Uint8Array());
      out[1] = message.code === null ? 0 : 1;
      view(out).setInt32(2, message.code ?? 0);
      return out;
    }
    case "resize": {
      const out = header(ServerStreamKind.resize, 12, new Uint8Array());
      view(out).setBigUint64(1, BigInt(message.seq));
      view(out).setUint16(9, message.cols);
      view(out).setUint16(11, message.rows);
      return out;
    }
  }
}

export function decodeServerStream(payload: Uint8Array): ServerStreamMessage {
  needs(payload, 1, "stream");
  const v = view(payload);
  switch (payload[0]) {
    case ServerStreamKind.snapshotBegin:
      needs(payload, 17, "snapshotBegin");
      return { kind: "snapshotBegin", seq: readU64(v, 1), length: readU64(v, 9) };
    case ServerStreamKind.snapshotData:
      return { kind: "snapshotData", data: payload.subarray(1) };
    case ServerStreamKind.output:
      needs(payload, 9, "output");
      return { kind: "output", seq: readU64(v, 1), data: payload.subarray(9) };
    case ServerStreamKind.exit:
      needs(payload, 6, "exit");
      return { kind: "exit", code: payload[1] === 0 ? null : v.getInt32(2) };
    case ServerStreamKind.resize:
      needs(payload, 13, "resize");
      return { kind: "resize", seq: readU64(v, 1), cols: v.getUint16(9), rows: v.getUint16(11) };
    default:
      throw new RangeError(`unknown server stream kind: ${payload[0]}`);
  }
}

export function encodeClientStream(message: ClientStreamMessage): Uint8Array {
  switch (message.kind) {
    case "input":
      return header(ClientStreamKind.input, 0, message.data);
    case "resync":
      return Uint8Array.of(ClientStreamKind.resync);
  }
}

export function decodeClientStream(payload: Uint8Array): ClientStreamMessage {
  needs(payload, 1, "stream");
  switch (payload[0]) {
    case ClientStreamKind.input:
      return { kind: "input", data: payload.subarray(1) };
    case ClientStreamKind.resync:
      return { kind: "resync" };
    default:
      throw new RangeError(`unknown client stream kind: ${payload[0]}`);
  }
}
