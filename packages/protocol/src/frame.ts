// 1本の接続に、制御と端末ごとのストリームを多重化するフレーム。
// SSHのstdioのように双方向のパイプが1本しか無いトランスポートにも載せるため、接続を増やさずチャネル番号で分ける。
//
// 形式: ペイロードの長さ（u32、ビッグエンディアン）・チャネル番号（u32、ビッグエンディアン）・ペイロード。
// Rust側（packages/protocol/rust/src/frame.rs）と同じ形式で、test-vectors.jsonを両方のテストが読む

/** フレームの頭の長さ（バイト） */
export const FRAME_HEADER_LENGTH = 8;

/** 制御（JSONのRPC）のチャネル。端末のストリームは1以降を使う */
export const CONTROL_CHANNEL = 0;

/**
 * 1フレームのペイロードの上限。壊れた・悪意のある長さで巨大な領域を確保しないための上限で、
 * スナップショットのように大きいものは複数フレームに分けて送る
 */
export const MAX_FRAME_PAYLOAD = 16 * 1024 * 1024;

export interface Frame {
  channel: number;
  payload: Uint8Array;
}

function checkU32(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${name} is out of u32 range: ${value}`);
  }
}

export function encodeFrame(channel: number, payload: Uint8Array): Uint8Array {
  checkU32("channel", channel);
  if (payload.length > MAX_FRAME_PAYLOAD) {
    throw new RangeError(`frame payload is too large: ${payload.length} bytes`);
  }
  const out = new Uint8Array(FRAME_HEADER_LENGTH + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length);
  view.setUint32(4, channel);
  out.set(payload, FRAME_HEADER_LENGTH);
  return out;
}

/** 読み取りの途中で切れたバイト列を溜め、揃ったフレームから返す */
export class FrameDecoder {
  #buffer: Uint8Array = new Uint8Array(0);

  /**
   * 届いたバイト列を足し、揃ったフレームを返す。上限を超える長さが来たら投げる
   * （以降のバイト列はフレームの境目が分からないので、接続ごと捨てる）
   */
  push(chunk: Uint8Array): Frame[] {
    if (this.#buffer.length === 0) {
      this.#buffer = chunk;
    } else {
      const joined = new Uint8Array(this.#buffer.length + chunk.length);
      joined.set(this.#buffer);
      joined.set(chunk, this.#buffer.length);
      this.#buffer = joined;
    }
    const frames: Frame[] = [];
    let offset = 0;
    while (this.#buffer.length - offset >= FRAME_HEADER_LENGTH) {
      const view = new DataView(
        this.#buffer.buffer,
        this.#buffer.byteOffset + offset,
        FRAME_HEADER_LENGTH,
      );
      const length = view.getUint32(0);
      if (length > MAX_FRAME_PAYLOAD) {
        throw new RangeError(`frame payload is too large: ${length} bytes`);
      }
      const end = offset + FRAME_HEADER_LENGTH + length;
      if (this.#buffer.length < end) break;
      frames.push({
        channel: view.getUint32(4),
        // 呼び出し側が持ち続けても、次に届くバイト列で書き換わらないよう写す
        payload: this.#buffer.slice(offset + FRAME_HEADER_LENGTH, end),
      });
      offset = end;
    }
    this.#buffer = this.#buffer.slice(offset);
    return frames;
  }

  /** 溜まっている途中のバイト数 */
  get pending(): number {
    return this.#buffer.length;
  }
}
