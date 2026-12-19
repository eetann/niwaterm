import { describe, expect, test } from "bun:test";
import vectors from "../test-vectors.json";
import { encodeFrame, FrameDecoder, MAX_FRAME_PAYLOAD } from "./frame";

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
}

describe("encodeFrame", () => {
  for (const v of vectors.frames) {
    test(`Rust側と同じバイト列になる: ${v.name}`, () => {
      expect(encodeFrame(v.channel, fromHex(v.payload))).toEqual(fromHex(v.frame));
    });
  }

  test("u32に収まらないチャネル番号は投げる", () => {
    expect(() => encodeFrame(-1, new Uint8Array())).toThrow(RangeError);
    expect(() => encodeFrame(2 ** 32, new Uint8Array())).toThrow(RangeError);
  });
});

describe("FrameDecoder", () => {
  test("続けて届いた複数のフレームを順に返す", () => {
    const all = vectors.frames.map((v) => fromHex(v.frame));
    const joined = new Uint8Array(all.reduce((n, f) => n + f.length, 0));
    let offset = 0;
    for (const f of all) {
      joined.set(f, offset);
      offset += f.length;
    }
    const frames = new FrameDecoder().push(joined);
    expect(frames).toEqual(
      vectors.frames.map((v) => ({ channel: v.channel, payload: fromHex(v.payload) })),
    );
  });

  test("1バイトずつ届いても組み立てる", () => {
    const decoder = new FrameDecoder();
    const bytes = fromHex(vectors.frames[1]!.frame);
    const frames = [];
    for (const b of bytes) frames.push(...decoder.push(Uint8Array.of(b)));
    expect(frames).toEqual([{ channel: 0, payload: fromHex(vectors.frames[1]!.payload) }]);
    expect(decoder.pending).toBe(0);
  });

  test("返したペイロードは後から届いたバイト列で書き換わらない", () => {
    const decoder = new FrameDecoder();
    const [frame] = decoder.push(encodeFrame(1, Uint8Array.of(1, 2, 3)));
    decoder.push(encodeFrame(1, Uint8Array.of(9, 9, 9)));
    expect(frame!.payload).toEqual(Uint8Array.of(1, 2, 3));
  });

  test("上限を超える長さは投げる", () => {
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, MAX_FRAME_PAYLOAD + 1);
    expect(() => new FrameDecoder().push(header)).toThrow(RangeError);
  });
});
