import {
  addHost,
  findHost,
  normalizeHostAddress,
  parseHostAddress,
  parseHostsFile,
  removeHost,
  renameHost,
  serializeHosts,
  setHostConnected,
} from "./remote-hosts";
import { describe, expect, test } from "./testing";

describe("parseHostAddress", () => {
  test("ホスト名・IPv4・IPv6とポートを読む", () => {
    expect(parseHostAddress("my-pc:47321")).toEqual({ host: "my-pc", port: 47321 });
    expect(parseHostAddress(" 100.64.0.1:1 ")).toEqual({ host: "100.64.0.1", port: 1 });
    expect(parseHostAddress("[fd7a::1]:47321")).toEqual({ host: "fd7a::1", port: 47321 });
  });

  test("ポートが無い・範囲外・空白入りは断る", () => {
    expect(parseHostAddress("my-pc")).toBeNull();
    expect(parseHostAddress("my-pc:0")).toBeNull();
    expect(parseHostAddress("my-pc:70000")).toBeNull();
    expect(parseHostAddress("my pc:1")).toBeNull();
    expect(parseHostAddress("fd7a::1:47321")).toBeNull();
  });

  test("IPv6は角括弧を付けて整える", () => {
    expect(normalizeHostAddress(" [fd7a::1]:47321")).toBe("[fd7a::1]:47321");
    expect(normalizeHostAddress("my-pc:047321")).toBe("my-pc:47321");
  });
});

describe("addHost", () => {
  test("番号を振り、名前を省けばホスト名にする", () => {
    const first = addHost([], "my-desktop:47321");
    if (!first.ok) throw new Error(first.error);
    expect(first.host).toEqual({
      id: "host-1",
      name: "my-desktop",
      address: "my-desktop:47321",
      connected: true,
    });
    const second = addHost(first.hosts, "100.64.0.2:47321", " office ");
    if (!second.ok) throw new Error(second.error);
    expect(second.host.id).toBe("host-2");
    expect(second.host.name).toBe("office");
    expect(second.hosts).toHaveLength(2);
  });

  test("同じアドレスは足さずに繋いだことにする", () => {
    const hosts = [{ id: "host-3", name: "a", address: "my-pc:1", connected: false }];
    const result = addHost(hosts, "my-pc:1");
    if (!result.ok) throw new Error(result.error);
    expect(result.hosts).toEqual([{ ...hosts[0]!, connected: true }]);
  });

  test("形の違うアドレスは理由を返す", () => {
    const result = addHost([], "my-pc");
    expect(result.ok).toBe(false);
  });
});

describe("hosts.json", () => {
  test("書いたものを読み戻せる", () => {
    const hosts = [{ id: "host-1", name: "a", address: "my-pc:1", connected: true }];
    expect(parseHostsFile(serializeHosts(hosts))).toEqual(hosts);
  });

  test("壊れた中身・形の違う項目・重なったidは捨てる", () => {
    expect(parseHostsFile(null)).toEqual([]);
    expect(parseHostsFile("{")).toEqual([]);
    expect(parseHostsFile('{"hosts":{}}')).toEqual([]);
    const text = JSON.stringify({
      hosts: [
        { id: "host-1", name: "a", address: "my-pc:1", connected: false },
        { id: "host-1", name: "dup", address: "other:1", connected: false },
        { id: "host-2", name: "bad", address: "nope", connected: false },
        { id: "host-3", name: 1, address: "x:1", connected: false },
      ],
    });
    expect(parseHostsFile(text).map((h) => h.name)).toEqual(["a"]);
  });
});

describe("名前・繋いでいるかの変更と削除", () => {
  const hosts = [
    { id: "host-1", name: "a", address: "a:1", connected: true },
    { id: "host-2", name: "b", address: "b:1", connected: true },
  ];

  test("名前を付け直す。空なら変えない", () => {
    expect(renameHost(hosts, "host-2", " c ")[1]?.name).toBe("c");
    expect(renameHost(hosts, "host-2", "  ")[1]?.name).toBe("b");
  });

  test("繋いでいるかを変える・消す", () => {
    expect(setHostConnected(hosts, "host-1", false)[0]?.connected).toBe(false);
    expect(removeHost(hosts, "host-1").map((h) => h.id)).toEqual(["host-2"]);
  });
});

describe("findHost", () => {
  const hosts = [
    { id: "host-1", name: "My-Desktop", address: "100.64.0.1:47321", connected: true },
    { id: "host-2", name: "office", address: "office:47321", connected: false },
  ];

  test("id・名前（大文字小文字を問わない）・アドレスで探す", () => {
    expect(findHost(hosts, "host-2")?.name).toBe("office");
    expect(findHost(hosts, "my-desktop")?.id).toBe("host-1");
    expect(findHost(hosts, "100.64.0.1:47321")?.id).toBe("host-1");
    expect(findHost(hosts, "nope")).toBeNull();
  });
});
