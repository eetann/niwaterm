// 設定ファイル（エントリ）がシンボリックリンクでも読む。dotfilesで管理していると
// niwaterm.config.tsがリンクになっていることが多い

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchApp, type TestApp } from "../harness/app";

/** Windowsはシンボリックリンクの作成に開発者モードか管理者権限が要り、作れない環境がある */
function canSymlink(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "niwa-e2e-symlink-"));
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"), "file");
    return true;
  } catch (err) {
    console.warn(`シンボリックリンクを作れない環境のため確認を省きます: ${String(err)}`);
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const symlinkSupported = canSymlink();
let app: TestApp | undefined;

beforeAll(async () => {
  if (!symlinkSupported) return;
  app = await launchApp({
    config: (root) => {
      const dotfiles = join(root, "dotfiles");
      mkdirSync(dotfiles);
      // 書き込みはリンク越しにリンク先のファイルへ届く
      symlinkSync(
        join(dotfiles, "niwaterm.config.ts"),
        join(root, "config", "niwaterm.config.ts"),
        "file",
      );
      return { terminal: { scrollback: 3210 } };
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

test.skipIf(!symlinkSupported)("シンボリックリンクの設定ファイルを読み込む", async () => {
  expect(await app!.niwa.ok(["config", "show"])).toMatch(/scrollback\s+3210\b/);
});
