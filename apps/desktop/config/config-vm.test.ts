import { expect, test } from "nsh/test";
import { type ConfigVmHost, createConfigVm } from "./config-vm";

/** file: URLをパスへ（Windowsは`/C:/...`の先頭の`/`を落とす） */
function toPath(url: URL): string {
  const p = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:/u.test(p) ? p.slice(1) : p;
}

function fixture(name: string): string {
  return toPath(new URL(`./fixtures/${name}/niwaterm.config.ts`, import.meta.url));
}

const packageEntry = toPath(new URL("../../../packages/config/src/index.ts", import.meta.url));

interface Recorded {
  keybinds: [string, unknown][];
  logs: string[];
}

function host(recorded: Recorded): ConfigVmHost {
  return {
    niwa: {
      keybind(key: string, action: unknown) {
        recorded.keybinds.push([key, action]);
      },
      tab: { current: () => ({ tabId: "tab-1" }) },
      shell: {
        run: async (command: string) => {
          await new Promise((r) => setTimeout(r, 5));
          return { exitCode: 0, stdout: `ran ${command}`, stderr: "" };
        },
      },
    },
    log(level, message) {
      recorded.logs.push(`${level}: ${message}`);
    },
  };
}

function loaded(result: ReturnType<ReturnType<typeof createConfigVm>["load"]>) {
  if ("error" in result) throw new Error(result.error);
  return result.config as Record<string, unknown>;
}

test("設定ファイルの値と関数をアプリ側から使える", async () => {
  const recorded: Recorded = { keybinds: [], logs: [] };
  const h = host(recorded);
  const vm = createConfigVm(fixture("basic"), packageEntry, h);
  const result = vm.load();
  const config = loaded(result);
  expect(config["appearance"]).toEqual({ fontSize: 15 });
  expect(recorded.logs).toEqual(['log: loading {"ok":true}']);
  expect(!("error" in result) && result.files.some((f) => f.endsWith("part.ts"))).toBe(true);

  const keybindings = config["keybindings"] as (niwa: object) => unknown;
  expect(keybindings(h.niwa)).toBe(null);
  expect(recorded.keybinds.length).toBe(1);
  const [key, action] = recorded.keybinds[0]!;
  expect(key).toBe("g");
  expect((action as () => unknown)()).toBe("tab-1");

  const mouse = config["mouse"] as {
    selectionMenu: (s: object, niwa: object) => Promise<{ label: string; run: () => unknown }[]>;
  };
  const items = await mouse.selectionMenu({ text: "abc", cwd: "" }, h.niwa);
  expect(items[0]!.label).toBe("ran echo abc");
  expect(items[0]!.run()).toBe(3);
  vm.dispose();
});

test("タイマーと非同期の失敗が設定側へ届く", async () => {
  const h = host({ keybinds: [], logs: [] });
  const vm = createConfigVm(fixture("async"), packageEntry, h);
  const config = loaded(vm.load()) as Record<string, (...args: unknown[]) => Promise<unknown>>;
  expect(await config["later"]!()).toBe("later");
  expect(await config["missing"]!(h.niwa)).toBe("caught: niwa.nothing.hereはありません");
  let failed = "";
  await config["fail"]!().catch((e: Error) => {
    failed = e.message;
  });
  expect(failed).toContain("boom");
  vm.dispose();
});

test("読み込めない設定はエラーの文で返る", () => {
  const vm = createConfigVm(fixture("broken"), packageEntry, host({ keybinds: [], logs: [] }));
  const result = vm.load();
  expect("error" in result && result.error).toContain("broken config");
  vm.dispose();
});

test("validateで弾いた設定は捨て、前の設定を使い続ける", async () => {
  const vm = createConfigVm(fixture("async"), packageEntry, host({ keybinds: [], logs: [] }));
  const first = loaded(vm.load()) as Record<string, () => Promise<unknown>>;
  const rejected = vm.load(() => "形が違います");
  expect("error" in rejected && rejected.error).toBe("形が違います");
  expect("files" in rejected && rejected.files?.length).toBe(1);
  expect(await first["later"]!()).toBe("later");
  vm.dispose();
});
