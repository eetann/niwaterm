// サーバーのQuickJSに無い`TextDecoder`の代わり。packages/core/が使うUTF-8とUTF-16LEだけを読む
// （取り込んだコマンドの標準出力・`wsl.exe -l`の出力）。読めないバイトはU+FFFDにする

const REPLACEMENT = 0xfffd;

function decodeUtf8(bytes: Uint8Array): string {
  const codes: number[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i]!;
    const [length, min, first] =
      b < 0x80
        ? [1, 0, b]
        : b >= 0xc2 && b < 0xe0
          ? [2, 0x80, b & 0x1f]
          : b >= 0xe0 && b < 0xf0
            ? [3, 0x800, b & 0x0f]
            : b >= 0xf0 && b < 0xf5
              ? [4, 0x10000, b & 0x07]
              : [0, 0, 0];
    if (length === 0) {
      codes.push(REPLACEMENT);
      i += 1;
      continue;
    }
    // 途中で切れた・続きのバイトでない列は、そこまでの1列を1文字のU+FFFDにする（標準のTextDecoderと同じ）
    let code = first;
    let read = 1;
    while (read < length && i + read < bytes.length && (bytes[i + read]! & 0xc0) === 0x80) {
      code = (code << 6) | (bytes[i + read]! & 0x3f);
      read += 1;
    }
    if (read < length || code < min || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      codes.push(REPLACEMENT);
      i += read;
      continue;
    }
    codes.push(code);
    i += length;
  }
  let out = "";
  for (let start = 0; start < codes.length; start += 4096) {
    out += String.fromCodePoint(...codes.slice(start, start + 4096));
  }
  return out;
}

function decodeUtf16Le(bytes: Uint8Array): string {
  let out = "";
  const units: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    units.push(bytes[i]! | (bytes[i + 1]! << 8));
    if (units.length === 4096) out += String.fromCharCode(...units.splice(0));
  }
  out += String.fromCharCode(...units);
  if (bytes.length % 2 === 1) out += String.fromCharCode(REPLACEMENT);
  return out;
}

export class ServerTextDecoder {
  readonly encoding: "utf-8" | "utf-16le";

  constructor(label = "utf-8") {
    const normalized = label.trim().toLowerCase();
    if (normalized === "utf-8" || normalized === "utf8") this.encoding = "utf-8";
    else if (normalized === "utf-16le" || normalized === "utf-16") this.encoding = "utf-16le";
    else throw new RangeError(`unsupported encoding: ${label}`);
  }

  decode(input?: ArrayBuffer | ArrayBufferView): string {
    if (input === undefined) return "";
    const bytes =
      input instanceof Uint8Array
        ? input
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : new Uint8Array(input);
    return this.encoding === "utf-8" ? decodeUtf8(bytes) : decodeUtf16Le(bytes);
  }
}
