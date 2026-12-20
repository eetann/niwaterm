// サーバーのJSで`path`の代わりに使うもの（scripts/build-server-js.tsが`path`・`node:path`をここへ差し替える）。
// bunがブラウザ向けに入れる`path`はPOSIXの規則だけで、`C:\...`を相対パスとみなして`process.cwd()`を
// 呼ぶ（サーバーのQuickJSに`process`は無い）。サーバーはWindowsのパスもWSLのパスも扱うので、
// 区切りは`\`・`/`のどちらも受け付け、組み立てた結果は基準のパスの区切りに揃える

const DRIVE = /^[A-Za-z]:/;

function separatorOf(path: string): "\\" | "/" {
  return DRIVE.test(path) || path.startsWith("\\") ? "\\" : "/";
}

export function isAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\");
}

/** 右から見て最初の絶対パスを基準に、残りをつなげて`.`・`..`を畳む。絶対パスが無ければつなげるだけ */
export function resolve(...paths: string[]): string {
  let start = 0;
  for (let i = paths.length - 1; i >= 0; i--) {
    if (isAbsolute(paths[i]!)) {
      start = i;
      break;
    }
  }
  const parts = paths.slice(start).filter((p) => p !== "");
  const head = parts[0] ?? "";
  const sep = separatorOf(head);
  const root = DRIVE.test(head)
    ? `${head.slice(0, 2)}${sep}`
    : head.startsWith("/") || head.startsWith("\\")
      ? sep
      : "";
  const segments: string[] = [];
  for (const part of parts) {
    const body = DRIVE.test(part) ? part.slice(2) : part;
    for (const segment of body.split(/[\\/]+/)) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") {
        if (segments.length > 0 && segments.at(-1) !== "..") segments.pop();
        else if (root === "") segments.push("..");
        continue;
      }
      segments.push(segment);
    }
  }
  return root + segments.join(sep) || ".";
}

function trimTrailing(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed === "" || /^[A-Za-z]:$/.test(trimmed) ? path : trimmed;
}

export function basename(path: string): string {
  const trimmed = trimTrailing(path);
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
}

export function dirname(path: string): string {
  const trimmed = trimTrailing(path);
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) return ".";
  if (index === 0) return trimmed[0]!;
  // `C:\foo`の親は`C:\`
  if (index === 2 && DRIVE.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, index);
}
