// 設定ファイル（エントリ）がシンボリックリンクでも読む。dotfilesで管理していると
// niwaterm.config.tsがリンクになっていることが多い

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { launchApp, type TestApp } from "../harness/app";

let app: TestApp | undefined;
/** Windowsはシンボリックリンクの作成に開発者モードか管理者権限が要り、作れない環境がある */
let symlinkUnsupported = false;

beforeAll(async () => {
  app = await launchApp({
    config: (root) => {
      const dotfiles = join(root, "dotfiles");
      mkdirSync(dotfiles);
      try {
        // 書き込みはリンク越しにリンク先のファイルへ届く
        symlinkSync(
          join(dotfiles, "niwaterm.config.ts"),
          join(root, "config", "niwaterm.config.ts"),
          "file",
        );
      } catch {
        symlinkUnsupported = true;
      }
      return { terminal: { scrollback: 3210 } };
    },
  });
});

afterAll(async () => {
  await app?.stop();
});

test("シンボリックリンクの設定ファイルを読み込む", async () => {
  if (symlinkUnsupported) {
    console.warn("シンボリックリンクを作れない環境のため確認を省きました");
    return;
  }
  expect(await app!.niwa.ok(["config", "show"])).toMatch(/scrollback\s+3210\b/);
});
