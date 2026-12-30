import { createRecorder, describe, expect, test } from "./testing";
import { createWslHomeResolver } from "./wsl-home";

const log = () => {};

describe("createWslHomeResolver", () => {
  test("ディストロごとに1回だけ問い合わせ、分かったら知らせてキャッシュから返す", async () => {
    const asked: string[] = [];
    const resolved = createRecorder<void>();
    const homes = createWslHomeResolver({
      platform: "win32",
      lookup: async (distro) => {
        asked.push(distro);
        return `/home/${distro.toLowerCase()}`;
      },
      onResolved: () => resolved.push(),
      log,
    });
    expect(homes.homeOf("wsl.exe -d NixOS")).toBeUndefined();
    expect(homes.homeOf("wsl.exe -d NixOS")).toBeUndefined();
    await resolved.waitFor(1);
    expect(homes.homeOf("wsl.exe -d NixOS")).toBe("/home/nixos");
    expect(homes.homeOf("wsl.exe -d Ubuntu")).toBeUndefined();
    await resolved.waitFor(2);
    expect(homes.homeOf("wsl.exe -d Ubuntu")).toBe("/home/ubuntu");
    expect(asked).toEqual(["NixOS", "Ubuntu"]);
    expect(resolved.items).toHaveLength(2);
  });

  test("WSL以外のシェル・Windows以外では問い合わせない", () => {
    const asked: string[] = [];
    const lookup = async (distro: string) => {
      asked.push(distro);
      return "/home/me";
    };
    const win = createWslHomeResolver({ platform: "win32", lookup, onResolved: () => {}, log });
    expect(win.homeOf("powershell.exe -NoLogo")).toBeUndefined();
    expect(win.homeOf(undefined)).toBeUndefined();
    const mac = createWslHomeResolver({ platform: "darwin", lookup, onResolved: () => {}, log });
    expect(mac.homeOf("wsl.exe -d NixOS")).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("問い合わせに失敗したら知らせずログへ残し、再問い合わせもしない", async () => {
    const asked: string[] = [];
    const logs: string[] = [];
    const resolved = createRecorder<void>();
    const homes = createWslHomeResolver({
      platform: "win32",
      lookup: async (distro) => {
        asked.push(distro);
        if (distro === "NixOS") throw new Error("wsl.exe not found");
        return "/home/me";
      },
      onResolved: () => resolved.push(),
      log: (message) => logs.push(message),
    });
    homes.homeOf("wsl.exe -d NixOS");
    // 後から問い合わせたディストロの答えが届いた時点で、先の失敗の扱いは決まっている
    homes.homeOf("wsl.exe -d Ubuntu");
    await resolved.waitFor(1);
    expect(homes.homeOf("wsl.exe -d NixOS")).toBeUndefined();
    expect(asked).toEqual(["NixOS", "Ubuntu"]);
    expect(resolved.items).toHaveLength(1);
    expect(logs).toEqual(["NixOSのホームを引けません: Error: wsl.exe not found"]);
  });
});
