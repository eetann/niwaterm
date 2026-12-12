// 設定VMのグローバル。設定ファイルより先に評価する。
// `__host(method, args)`（Rust）はアプリ側へ問い合わせ、{ value } / { pending: id } / { error }を返す。
// pendingは後から`__settle(id, ok, value)`で決着する。
(() => {
  const host = globalThis.__host;
  delete globalThis.__host;
  const waiting = new Map();

  Object.defineProperty(globalThis, "__settle", {
    value(id, ok, value) {
      const entry = waiting.get(id);
      if (!entry) return;
      waiting.delete(id);
      if (ok) entry.resolve(value);
      else entry.reject(new Error(String(value)));
    },
  });

  function request(method, args) {
    const reply = host(method, args);
    if ("error" in reply) throw new Error(reply.error);
    if ("pending" in reply) {
      return new Promise((resolve, reject) => waiting.set(reply.pending, { resolve, reject }));
    }
    return reply.value;
  }

  // niwa.tab.create(...)のような呼び出しを、名前（"tab.create"）ごとアプリ側へ渡す。
  // APIの一覧をここへ書き写さないのは、アプリ側と二重管理になり、ずれたときに黙って壊れるため
  function api(path) {
    return new Proxy(function () {}, {
      get(_target, key) {
        if (typeof key !== "string") return undefined;
        // awaitやPromise.resolveにthenableと誤解されないようにする
        if (key === "then") return undefined;
        return api(path ? `${path}.${key}` : key);
      },
      apply(_target, _this, args) {
        return request(`niwa.${path}`, args);
      },
    });
  }
  globalThis.niwa = api("");

  const consoleApi = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    consoleApi[level] = (...args) => {
      request("console", [
        level,
        args
          .map((a) => {
            if (typeof a === "string") return a;
            if (a instanceof Error) return a.stack ? `${a}\n${a.stack}` : String(a);
            try {
              return JSON.stringify(a);
            } catch {
              return String(a);
            }
          })
          .join(" "),
      ]);
    };
  }
  globalThis.console = consoleApi;

  // タイマーはアプリ側で時間を待ってもらう。設定VMは自分では時間を進めない
  let nextTimer = 1;
  const active = new Set();
  function schedule(fn, ms, args, repeat) {
    const id = nextTimer++;
    const delay = Math.max(0, Number(ms) || 0);
    active.add(id);
    const tick = () =>
      request("timer.sleep", [delay]).then(() => {
        if (!active.has(id)) return;
        if (repeat) tick();
        else active.delete(id);
        fn(...args);
      });
    tick();
    return id;
  }
  globalThis.setTimeout = (fn, ms, ...args) => schedule(fn, ms, args, false);
  globalThis.setInterval = (fn, ms, ...args) => schedule(fn, ms, args, true);
  globalThis.clearTimeout = (id) => {
    active.delete(id);
  };
  globalThis.clearInterval = globalThis.clearTimeout;
  globalThis.queueMicrotask = (fn) => {
    void Promise.resolve().then(fn);
  };
})();
