import { expect, test } from "nsh/test";
import { createRecorder } from "../../../packages/core/testing-recorder";
import type { AppStates } from "../layout/app-state";
import { createHostsState } from "./hosts-state";
import type { RemoteModelConnection } from "./remote-app-state";

function fakeRemote() {
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  const served = createRecorder<string[]>();
  const watched = createRecorder<void>();
  const remote = {
    client: {
      get closed() {
        watched.push();
        return closed;
      },
      close,
      call: async () => null,
    },
    exiting: () => null,
    serveGui: async (handlers: object) => {
      served.push(Object.keys(handlers));
    },
  } as unknown as RemoteModelConnection;
  return {
    remote,
    served,
    /** 繋がった扱いになり、切れるのを待ち始めたら決着する。この時点で名乗りは済んでいる */
    watched: watched.waitFor(1),
    drop: () => close(),
  };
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

test("作った直後にserveGuiを呼んでも、最初の接続へGUIとして1回だけ名乗る", async () => {
  const first = fakeRemote();
  const hosts = hostsOf(first.remote, () => Promise.reject(new Error("unused")));
  hosts.serveGui(() => ({ "gui.test": () => null }));
  await first.watched;
  expect(first.served.items).toEqual([["gui.test"]]);
  hosts.dispose();
});

test("切れて繋ぎ直したら、新しい接続へも1回だけ名乗る", async () => {
  const first = fakeRemote();
  const second = fakeRemote();
  const hosts = hostsOf(first.remote, async () => second.remote);
  hosts.serveGui(() => ({ "gui.test": () => null }));
  await first.watched;
  first.drop();
  await second.watched;
  expect(first.served.items).toHaveLength(1);
  expect(second.served.items).toEqual([["gui.test"]]);
  hosts.dispose();
});
