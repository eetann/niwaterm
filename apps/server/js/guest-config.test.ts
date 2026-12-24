import { describe, expect, test } from "bun:test";
import type { ServerConfig as ConfigFunctions } from "../../../packages/core/config-remote";
import type { ServerConfig } from "./config";
import { createGuestConfigs, routeConfigHandlers } from "./guest-config";
import type { ServerNiwa } from "./niwa";

function setup() {
  const log: string[] = [];
  let loaded = true;
  const guests = createGuestConfigs({
    write: (conn, payload) => {
      log.push(`write ${conn} ${Object.keys(payload.files).join(",")}`);
      return `/tmp/${conn}/${payload.entry}`;
    },
    remove: (conn) => log.push(`remove ${conn}`),
    createNiwa: (conn, entry) => {
      log.push(`niwa ${conn} ${entry}`);
      return {} as ServerNiwa;
    },
    createFunctions: (conn) =>
      ({
        handlers: { "config.keybind.run": () => `guest ${conn}` },
        rebuild: () => log.push(`rebuild ${conn}`),
        dispose: () => log.push(`dispose ${conn}`),
      }) as unknown as ConfigFunctions,
    load: (entry, _niwa, onLoad) => {
      onLoad();
      return {
        status: () => ({ entry, loaded, error: loaded ? null : "SyntaxError" }),
        settled: Promise.resolve(),
        reload: () => log.push("reload"),
        stop: () => log.push("stop"),
      } satisfies ServerConfig;
    },
  });
  return {
    guests,
    log,
    fail: () => {
      loaded = false;
    },
  };
}

const payload = { entry: "niwaterm.config.ts", files: { "niwaterm.config.ts": "x" } };

describe("createGuestConfigs", () => {
  test("接続ごとに設定を読み、2度目は書き直して読み直す", () => {
    const s = setup();
    expect(s.guests.load(3, payload)).toEqual({ loaded: true, error: null });
    s.fail();
    expect(s.guests.load(3, payload)).toEqual({ loaded: false, error: "SyntaxError" });
    expect(s.log).toEqual([
      "write 3 niwaterm.config.ts",
      "niwa 3 /tmp/3/niwaterm.config.ts",
      "rebuild 3",
      "write 3 niwaterm.config.ts",
      "reload",
    ]);
  });

  test("切れたら設定VMを止めてファイルを消す", () => {
    const s = setup();
    s.guests.load(3, payload);
    s.guests.drop(3);
    s.guests.drop(3);
    expect(s.log.slice(-3)).toEqual(["stop", "dispose 3", "remove 3"]);
    expect(s.guests.handlersOf(3)).toBeNull();
  });
});

describe("routeConfigHandlers", () => {
  test("ゲストの設定を持つ接続の呼び出しだけをゲストの設定へ回す", () => {
    const s = setup();
    s.guests.load(3, payload);
    const handlers = routeConfigHandlers({ "config.keybind.run": () => "host" }, s.guests);
    const run = handlers["config.keybind.run"]!;
    expect(run(null, { conn: 3 } as never)).toBe("guest 3");
    expect(run(null, { conn: 4 } as never)).toBe("host");
  });
});
