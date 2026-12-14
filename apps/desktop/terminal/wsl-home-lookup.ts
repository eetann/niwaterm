import { ShellRun } from "niwaterm-native";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** wsl.exeでディストロの既定ユーザーのホームを問い合わせる。失敗はnull */
export async function lookupWslHome(distro: string): Promise<string | null> {
  try {
    // `-e`はログインシェルを経由しないので、どのディストロにもある/bin/shの組み込みprintfで出す
    const result: unknown = await new ShellRun({
      argv: ["wsl.exe", "-d", distro, "-e", "/bin/sh", "-c", 'printf %s "$HOME"'],
    }).wait();
    if (!isRecord(result) || result["exitCode"] !== 0) return null;
    // Linux側のプロセスが直接書く出力なので、wsl.exe自身のメッセージと違いUTF-8で届く
    const out = typeof result["stdout"] === "string" ? result["stdout"].trim() : "";
    return out.startsWith("/") ? out : null;
  } catch (err) {
    console.error(`[wsl] ${distro}のホームを引けません: ${String(err)}`);
    return null;
  }
}
