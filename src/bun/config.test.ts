import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultAppearance } from "@niwaterm/config";
import { configDirPath, configFilePath, loadUserConfig, restoreConfigDirInMessage } from "./config";

describe("configFilePath", () => {
  const originalConfigDir = process.env["NIWATERM_CONFIG_DIR"];

  afterEach(() => {
    if (originalConfigDir === undefined) delete process.env["NIWATERM_CONFIG_DIR"];
    else process.env["NIWATERM_CONFIG_DIR"] = originalConfigDir;
  });

  test(".config/niwaterm/niwaterm.config.ts を指す", () => {
    delete process.env["NIWATERM_CONFIG_DIR"];
    // Windowsは区切りが \ になるため正規化してから比較する
    expect(configFilePath().replaceAll("\\", "/")).toMatch(
      /\.config\/niwaterm\/niwaterm\.config\.ts$/,
    );
  });

  test("NIWATERM_CONFIG_DIRを指定するとそのディレクトリ配下を指す", () => {
    process.env["NIWATERM_CONFIG_DIR"] = join(tmpdir(), "niwaterm-wip-config");
    expect(configDirPath()).toBe(join(tmpdir(), "niwaterm-wip-config"));
    expect(configFilePath()).toBe(join(tmpdir(), "niwaterm-wip-config", "niwaterm.config.ts"));
  });

  test("NIWATERM_CONFIG_DIRが空文字なら既定のディレクトリを使う", () => {
    process.env["NIWATERM_CONFIG_DIR"] = "";
    expect(configDirPath().replaceAll("\\", "/")).toMatch(/\.config\/niwaterm$/);
  });
});

describe("loadUserConfig", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "niwaterm-config-test-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** 読み込み失敗（configはnull・errorに理由が入る）を確かめる */
  async function expectLoadFailure(path: string): Promise<void> {
    const result = await loadUserConfig(path);
    expect(result.config).toBeNull();
    expect(result.error).toBeTruthy();
  }

  test("ファイルが存在しない場合はconfig・errorともnullを返す（失敗と区別する）", async () => {
    expect(await loadUserConfig(join(dir, "not-found.config.ts"))).toEqual({
      config: null,
      error: null,
    });
  });

  test("export defaultされたオブジェクトを読み込める", async () => {
    const path = join(dir, "valid.config.ts");
    await writeFile(
      path,
      `export default { keybindings: { prefix: "ctrl+b", bindings: { d: "close-tile" } } };\n`,
    );
    expect((await loadUserConfig(path)).config).toEqual({
      keybindings: { prefix: "ctrl+b", bindings: { d: "close-tile" } },
    });
  });

  test("構文エラーの場合はconfigがnullになり、errorへ理由が入る", async () => {
    const path = join(dir, "broken.config.ts");
    await writeFile(path, "export default { this is not valid typescript ;;;\n");
    await expectLoadFailure(path);
  });

  test("importできないモジュールを参照している場合もerrorへ理由が入る", async () => {
    const path = join(dir, "missing-import.config.ts");
    await writeFile(
      path,
      `import { x } from "./does-not-exist.ts";\nexport default { appearance: { fontSize: x } };\n`,
    );
    const result = await loadUserConfig(path);
    expect(result.config).toBeNull();
    expect(result.error).toContain("does-not-exist");
    // importは一時ディレクトリのコピーに対して走るが、メッセージには元の設定ディレクトリが出る
    expect(result.error).toContain(dir);
    expect(result.error).not.toMatch(/niwaterm-config-[A-Za-z0-9]{6}[/\\]/u);
  });

  test("keybindings以外の形（配列やnull）の場合は読み込み失敗として扱う", async () => {
    const path = join(dir, "invalid-shape.config.ts");
    await writeFile(path, "export default { keybindings: null };\n");
    await expectLoadFailure(path);
  });

  test("keybindingsが関数（KeybindingsFn）の場合も読み込める", async () => {
    const path = join(dir, "fn-keybindings.config.ts");
    await writeFile(
      path,
      `export default { keybindings: (niwa) => { niwa.keybind("d", "close-tile"); } };\n`,
    );
    const loaded = (await loadUserConfig(path)).config;
    expect(typeof loaded?.keybindings).toBe("function");
  });

  test("appearance以外の形（配列やnull）の場合は読み込み失敗として扱う", async () => {
    const path = join(dir, "invalid-appearance-shape.config.ts");
    await writeFile(path, "export default { appearance: null };\n");
    await expectLoadFailure(path);
  });

  test("browser以外の形（配列やnull）の場合は読み込み失敗として扱う", async () => {
    const path = join(dir, "invalid-browser-shape.config.ts");
    await writeFile(path, "export default { browser: null };\n");
    await expectLoadFailure(path);
  });

  test("mouse以外の形（配列やnull）の場合は読み込み失敗として扱う", async () => {
    const path = join(dir, "invalid-mouse-shape.config.ts");
    await writeFile(path, "export default { mouse: null };\n");
    await expectLoadFailure(path);
  });

  test("shell以外の形（配列やnull）の場合は読み込み失敗として扱う", async () => {
    const path = join(dir, "invalid-shell-shape.config.ts");
    await writeFile(path, "export default { shell: null };\n");
    await expectLoadFailure(path);
  });

  test("同一パスへの2回目の読み込みでも、ファイルが更新されていれば最新の内容を返す（キャッシュバスティング）", async () => {
    const path = join(dir, "hot-reload.config.ts");
    await writeFile(path, `export default { keybindings: { bindings: { d: "close-tile" } } };\n`);
    expect((await loadUserConfig(path)).config).toEqual({
      keybindings: { bindings: { d: "close-tile" } },
    });
    await writeFile(path, `export default { keybindings: { bindings: { d: "new-tab" } } };\n`);
    expect((await loadUserConfig(path)).config).toEqual({
      keybindings: { bindings: { d: "new-tab" } },
    });
  });

  test("複数ファイル分割: エントリがimportする非エントリファイルの更新も2回目の読み込みで反映される", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    const fontPath = join(dir, "font.ts");
    await writeFile(fontPath, "export const fontSize = 14;\n");
    await writeFile(
      entryPath,
      `import { fontSize } from "./font";\nexport default { appearance: { fontSize } };\n`,
    );
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 14 } });

    await writeFile(fontPath, "export const fontSize = 20;\n");
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 20 } });
  });

  test("複数ファイル分割: サブディレクトリ配置の非エントリファイルも解決できる", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    await mkdir(join(dir, "keys"), { recursive: true });
    const keysPath = join(dir, "keys", "vim.ts");
    await writeFile(
      keysPath,
      `export function applyVimKeys(niwa) { niwa.keybind("d", "close-tile"); }\n`,
    );
    await writeFile(
      entryPath,
      `import { applyVimKeys } from "./keys/vim";\nexport default { keybindings: applyVimKeys };\n`,
    );
    const loaded = (await loadUserConfig(entryPath)).config;
    expect(typeof loaded?.keybindings).toBe("function");
  });

  test("node_modules配下のパッケージimportはシンボリックリンク越しに解決できる（@niwaterm/config相当）", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    const pkgDir = join(dir, "node_modules", "fake-pkg");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "fake-pkg", main: "index.ts" }),
    );
    await writeFile(join(pkgDir, "index.ts"), "export const fontSize = 18;\n");
    await writeFile(
      entryPath,
      `import { fontSize } from "fake-pkg";\nexport default { appearance: { fontSize } };\n`,
    );
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 18 } });
  });

  test("@niwaterm/configはnode_modulesが無くてもアプリ自身のモジュールへ解決される", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    await writeFile(
      join(dir, "keys.ts"),
      `export { defaultAppearance } from "@niwaterm/config";\n`,
    );
    await writeFile(
      entryPath,
      [
        `import { defineConfig } from "@niwaterm/config";`,
        `import { defaultAppearance } from "./keys.ts";`,
        `export default defineConfig({ appearance: { fontSize: defaultAppearance.fontSize + 1 } });`,
      ].join("\n"),
    );
    expect((await loadUserConfig(entryPath)).config).toEqual({
      appearance: { fontSize: defaultAppearance.fontSize + 1 },
    });
  });

  test("ユーザー側のnode_modulesに古い@niwaterm/configがあってもアプリ自身のモジュールが優先される", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    const pkgDir = join(dir, "node_modules", "@niwaterm", "config");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "@niwaterm/config", main: "index.ts" }),
    );
    await writeFile(
      join(pkgDir, "index.ts"),
      `export const defineConfig = () => ({ stale: true });\n`,
    );
    await writeFile(
      entryPath,
      `import { defineConfig } from "@niwaterm/config";\nexport default defineConfig({ appearance: { fontSize: 15 } });\n`,
    );
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 15 } });
  });

  test("設定ディレクトリにリンク切れのシンボリックリンクがあっても読み込める", async () => {
    const entryPath = join(dir, "niwaterm.config.ts");
    await symlink(join(dir, "missing.json"), join(dir, "package.json"));
    await writeFile(entryPath, `export default { appearance: { fontSize: 19 } };\n`);
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 19 } });
  });

  test("エントリファイル自体がシンボリックリンクでも解決できる（dotfiles管理でniwaterm.config.ts等をリンクしている場合）", async () => {
    const realPath = join(dir, "real.config.ts");
    const entryPath = join(dir, "niwaterm.config.ts");
    await writeFile(realPath, `export default { appearance: { fontSize: 22 } };\n`);
    await symlink(realPath, entryPath);
    expect((await loadUserConfig(entryPath)).config).toEqual({ appearance: { fontSize: 22 } });
  });
});

describe("restoreConfigDirInMessage", () => {
  test("Windowsの一時importディレクトリを設定ディレクトリへ置き換える", () => {
    const message = String.raw`ResolveMessage: Cannot find module './handlers.ts' imported from C:\Users\me\AppData\Local\Temp\niwaterm-config-DTFnBI\niwaterm.config.ts`;
    expect(restoreConfigDirInMessage(message, String.raw`C:\Users\me\.config\niwaterm`)).toBe(
      String.raw`ResolveMessage: Cannot find module './handlers.ts' imported from C:\Users\me\.config\niwaterm\niwaterm.config.ts`,
    );
  });

  test("一時ディレクトリが出てこないメッセージはそのまま返す", () => {
    expect(restoreConfigDirInMessage("SyntaxError: Unexpected token", "/home/me")).toBe(
      "SyntaxError: Unexpected token",
    );
  });
});
