import { expect, test } from "nsh/test";
import type { AppStates } from "../layout/app-state";
import { createHostsState } from "./hosts-state";
import type { RemoteModelConnection } from "./remote-app-state";

function fakeRemote() {
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  const served: string[][] = [];
  const remote = {
    client: { closed, close, call: async () => null },
    exiting: () => null,
    serveGui: async (handlers: object) => {
      served.push(Object.keys(handlers));
    },
  } as unknown as RemoteModelConnection;
  return { remote, served, drop: () => close() };
}

function hostsOf(initial: RemoteModelConnection, reconnect: () => Promise<RemoteModelConnection>) {
  return createHostsState({
    local: { initial, reconnect },
    connectRemote: () => Promise.reject(new Error("unused")),
    createApp: () => ({ dispose: () => {} }) as unknown as AppStates,
    onLocalServerExited: () => {},
    readHosts: () => null,
    writeHosts: () => {},
    log: () => {},
  });
}

const settle = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("作った直後にserveGuiを呼んでも、最初の接続へGUIとして1回だけ名乗る", async () => {
  const first = fakeRemote();
  const hosts = hostsOf(first.remote, () => Promise.reject(new Error("unused")));
  hosts.serveGui(() => ({ "gui.test": () => null }));
  await settle();
  expect(first.served).toEqual([["gui.test"]]);
  hosts.dispose();
});

test("切れて繋ぎ直したら、新しい接続へも1回だけ名乗る", async () => {
  const first = fakeRemote();
  const second = fakeRemote();
  const hosts = hostsOf(first.remote, async () => second.remote);
  hosts.serveGui(() => ({ "gui.test": () => null }));
  await settle();
  first.drop();
  await settle(1200);
  expect(first.served).toHaveLength(1);
  expect(second.served).toEqual([["gui.test"]]);
  hosts.dispose();
});
