// 接続先のホストを見ている間も手元の設定の関数を動かすため、手元の設定ファイルを接続先のサーバーへ送り、
// その接続専用の設定VMで評価させる（ゲストの設定）。関数は接続先のモデルを触る。
// 送るのは設定ファイルと、そこからimportしたファイルのうち設定ディレクトリの中にあるもの

/** GUIが接続先のサーバーへ手元の設定を送る。答えは`GuestConfigAnswer` */
export const CONFIG_GUEST_LOAD = "config.guest.load";

export interface GuestConfigPayload {
  /** 設定ファイルの、設定ディレクトリからの相対パス（`/`区切り） */
  entry: string;
  /** 設定ディレクトリからの相対パス（`/`区切り）→中身 */
  files: Record<string, string>;
}

export interface GuestConfigAnswer {
  /** 設定を読めたか（読めなかったときも、前に読めた設定があればそれを使い続ける） */
  loaded: boolean;
  error: string | null;
}

/** 送れる合計の大きさの上限（文字数）。設定ファイルとしては十分で、フレームの上限より小さい */
export const GUEST_CONFIG_MAX_CHARS = 4 * 1024 * 1024;

/** `/`区切りにし、`.`・`..`の要素を畳む（設定VMは`dir/./a.ts`のような形でファイルを返すことがある） */
function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/gu, "/").split("/")) {
    if (part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}

/**
 * 設定ディレクトリの中を指す相対パスか（`..`・絶対パス・ドライブ名・空の要素を含まない）。
 * 受け取ったサーバーが、決めたディレクトリの外へ書かないために確かめる
 */
export function isSafeRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || /^[A-Za-z]:/u.test(path) || path.includes("\\")) {
    return false;
  }
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** `path`の、`dir`からの相対パス（`/`区切り）。`dir`の外ならnull */
export function relativeTo(dir: string, path: string): string | null {
  const base = normalize(dir).replace(/\/+$/u, "");
  const full = normalize(path);
  // Windowsのパスは大文字小文字を区別しないので、比べるときだけ揃える
  const insensitive = /^[A-Za-z]:\//u.test(base);
  const prefix = `${base}/`;
  const matches = insensitive
    ? full.toLowerCase().startsWith(prefix.toLowerCase())
    : full.startsWith(prefix);
  if (!matches) return null;
  const rel = full.slice(prefix.length);
  return isSafeRelativePath(rel) ? rel : null;
}

export type GuestPayloadResult =
  | { ok: true; payload: GuestConfigPayload; skipped: string[] }
  | { ok: false; error: string };

/**
 * 手元で読んだ設定ファイルの一覧から、接続先へ送るものを組む。設定ディレクトリの外のファイルは送らずに`skipped`へ並べる
 */
export function buildGuestConfigPayload(
  configDir: string,
  entry: string,
  files: readonly string[],
  read: (path: string) => string | null,
  /** 送らなくても困らないファイルのあるディレクトリ（接続先も持っている`@niwaterm/config`のソース）。`skipped`に並べない */
  providedDirs: readonly string[] = [],
): GuestPayloadResult {
  const entryRel = relativeTo(configDir, entry);
  if (entryRel === null)
    return { ok: false, error: `設定ファイルが設定ディレクトリの外です: ${entry}` };
  const out: Record<string, string> = {};
  const skipped: string[] = [];
  let total = 0;
  for (const path of [entry, ...files]) {
    const rel = relativeTo(configDir, path);
    if (rel === null) {
      if (!providedDirs.some((dir) => relativeTo(dir, path) !== null)) skipped.push(path);
      continue;
    }
    if (rel in out) continue;
    const text = read(path);
    if (text === null) {
      if (rel === entryRel) return { ok: false, error: `設定ファイルを読めません: ${entry}` };
      skipped.push(path);
      continue;
    }
    total += text.length;
    if (total > GUEST_CONFIG_MAX_CHARS) {
      return { ok: false, error: "設定ファイルが大きすぎて接続先へ送れません" };
    }
    out[rel] = text;
  }
  return { ok: true, payload: { entry: entryRel, files: out }, skipped };
}

/** サーバーが受け取った送り物を確かめる。形が違う・ディレクトリの外を指すならnull */
export function guestConfigPayloadOf(params: unknown): GuestConfigPayload | null {
  const p = params as Partial<GuestConfigPayload> | null;
  if (typeof p?.entry !== "string" || typeof p.files !== "object" || p.files === null) return null;
  const files: Record<string, string> = {};
  for (const [rel, text] of Object.entries(p.files)) {
    if (!isSafeRelativePath(rel) || typeof text !== "string") return null;
    files[rel] = text;
  }
  if (!isSafeRelativePath(p.entry) || !(p.entry in files)) return null;
  return { entry: p.entry, files };
}
