import { describe, expect, test } from "bun:test";
import type { UserConfigOptions } from "../../../packages/core/user-config";
import { type ConfigHost, loadServerConfig, openConfigVm, watchFiles } from "./config";

function fakeHost(overrides: Partial<ConfigHost> = {}): ConfigHost {
  const fail = () => {
    throw new Error("not used");
  };
  return {
    configOpen: fail,
    configLoad: fail,
    configCommit: fail,
    configDiscard: fail,
    configCall: fail,
    configSettle: fail,
    configRelease: fail,
    configDispose: fail,
    statFiles: fail,
    ...overrides,
  };
}

describe("openConfigVm", () => {
  test("値をJSONの文字列にして渡し、答えを読み戻す", () => {
    const calls: unknown[][] = [];
    let answer: ((id: number, method: string, args: string) => string) | undefined;
    const host = fakeHost({
      configOpen: (entry, pkg, a) => {
        answer = a;
        calls.push(["open", entry, pkg]);
        return 7;
      },
      configCall: (handle, id, args) => {
        calls.push(["call", handle, id, args]);
        return JSON.stringify({ done: 1 });
      },
      configSettle: (handle, request, ok, value) => {
        calls.push(["settle", handle, request, ok, value]);
        return "[]";
      },
    });
    const vm = openConfigVm(
      host,
      "/c.ts",
      "/pkg.ts",
    )((id, method, args) => ({
      value: [id, method, args],
    }));
    expect(vm.call(3, [{ a: 1 }])).toEqual({ done: 1 });
    expect(vm.settle(4, false, "boom")).toEqual([]);
    expect(answer?.(9, "niwa.x", "[1]")).toBe(JSON.stringify({ value: [9, "niwa.x", [1]] }));
    expect(calls).toEqual([
      ["open", "/c.ts", "/pkg.ts"],
      ["call", 7, 3, '[{"a":1}]'],
      ["settle", 7, 4, false, '"boom"'],
    ]);
  });
});

describe("watchFiles", () => {
  test("待っていない間の変化も次のchangedで知らせる", async () => {
    let stamp = "a";
    let statted = Promise.withResolvers<void>();
    const statFiles = () => {
      statted.resolve();
      return stamp;
    };
    const watcher = watchFiles(fakeHost({ statFiles }), ["/c.ts"]);
    stamp = "b";
    expect(await watcher.changed()).toBe(true);
    const next = watcher.changed();
    // 変わっていないのを1度見比べた後の変化も拾う
    statted = Promise.withResolvers<void>();
    await statted.promise;
    stamp = "c";
    expect(await next).toBe(true);
    watcher.close();
  });

  test("closeしたら待っている呼び出しはfalseで終わる", async () => {
    const watcher = watchFiles(fakeHost({ statFiles: () => "same" }), ["/c.ts"]);
    const waiting = watcher.changed();
    watcher.close();
    expect(await waiting).toBe(false);
    expect(await watcher.changed()).toBe(false);
  });
});

describe("loadServerConfig", () => {
  const log = () => {};

  test("設定ファイルを渡されなければ読まない", () => {
    let watched = false;
    const config = loadServerConfig(fakeHost(), { entry: null, packageEntry: "/p", log }, () => {
      watched = true;
      return { stop() {}, reload() {} };
    });
    expect(config.status()).toEqual({ entry: null, loaded: false, error: null });
    expect(watched).toBe(false);
  });

  test("@niwaterm/configが見つからなければ誤りにする", () => {
    const config = loadServerConfig(
      fakeHost(),
      { entry: "/c.ts", packageEntry: null, log },
      () => ({ stop() {}, reload() {} }),
    );
    expect(config.status().error).toContain("@niwaterm/config");
  });

  test("読めた・読めなかったを覚える", () => {
    let options: UserConfigOptions | undefined;
    const config = loadServerConfig(
      fakeHost(),
      { entry: "/c.ts", packageEntry: "/p", log },
      (o) => {
        options = o;
        return { stop() {}, reload() {} };
      },
    );
    options?.onLoad({ shell: "zsh" }, ["/c.ts"]);
    expect(config.status()).toEqual({ entry: "/c.ts", loaded: true, error: null });
    options?.onError("SyntaxError");
    expect(config.status()).toEqual({ entry: "/c.ts", loaded: true, error: "SyntaxError" });
    options?.onLoad(null, []);
    expect(config.status()).toEqual({ entry: "/c.ts", loaded: false, error: null });
  });

  test("設定の関数へ渡すniwaは呼ばれた時点のものを引き、読み直しを頼める", () => {
    let options: UserConfigOptions | undefined;
    let reloaded = 0;
    const holder = { niwa: { first: true } as object, isNiwa: (v: unknown) => v === holder.niwa };
    const config = loadServerConfig(
      fakeHost(),
      { entry: "/c.ts", packageEntry: "/p", log, niwa: holder },
      (o) => {
        options = o;
        return { stop() {}, reload: () => void (reloaded += 1) };
      },
    );
    const next = { second: true };
    holder.niwa = next;
    expect(options?.host.niwa).toBe(next);
    expect(options?.host.isNiwa?.(next)).toBe(true);
    config.reload();
    expect(reloaded).toBe(1);
  });
});
