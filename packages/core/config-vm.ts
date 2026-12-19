// 設定ファイルを専用のVM（packages/config-vm。GUIはRust拡張の`ConfigVm`、サーバーは内蔵QuickJSの宿主関数）で評価し、アプリ側から普通の値・関数として扱えるようにする。
// 設定VMとはJSONでしかやりとりできないため、関数は{ $fn: id }の目印で行き来する。
// 目印はここで呼べる関数へ戻し、同期で終わる関数は同期のまま、アプリ側の答えを待つ関数はPromiseを返す。

/** 設定VMの本体（GUIはRust拡張の`ConfigVm`）。値はJSONに載る形でやりとりする */
export interface NativeConfigVm {
  /** `{ config, files }`か`{ error }` */
  load(): unknown;
  commit(): void;
  discard(): void;
  /** `{ done }`・`{ error }`・`{ pending: task }`・`{ resolved }`・`{ rejected }` */
  call(id: number, args: unknown): unknown;
  /** 決着した呼び出し`[{ task, done | error }]` */
  settle(request: number, ok: boolean, value: unknown): unknown;
  release(id: number): void;
  dispose(): void;
}

/**
 * 設定VMからの問い合わせ`(id, method, args)`に`{ value }`・`{ pending: true }`・`{ error }`で答える関数。
 * `pending`にしたものは後から`NativeConfigVm.settle`で同じ`id`に答える
 */
export type ConfigVmAnswer = (id: number, method: string, args: unknown) => unknown;

/** 設定ファイルを`answer`につないだ設定VMを作る */
export type OpenConfigVm = (answer: ConfigVmAnswer) => NativeConfigVm;

/** 設定VMからの`niwa.*`・`console.*`を受けるアプリ側 */
export interface ConfigVmHost {
  /** 設定の関数へ`niwa`として渡すオブジェクト。設定VMの`niwa.tab.create(...)`はこれの`tab.create(...)`になる */
  niwa: object;
  /**
   * `niwa`以外にも`niwa`として渡すオブジェクトか。設定を読み直すたびに`niwa`を作り直す呼び出し元が、
   * 新しい`niwa`を`{ $niwa: true }`の目印にさせるため。渡したものが以降の`niwa.*`の呼び先になる
   */
  isNiwa?(value: unknown): boolean;
  /** 設定ファイルの`console.*` */
  log(level: string, message: string): void;
}

export type ConfigVmLoadResult =
  | {
      /** default export（無ければモジュール全体）。関数は呼べる関数に戻してある */
      config: unknown;
      /** 読み込んだファイル。ホットリロードで見張る */
      files: string[];
    }
  | {
      error: string;
      /** 読めたが`validate`で弾いたときの、読み込んだファイル。直した保存を拾うため見張る */
      files?: string[];
    };

export interface ConfigVmClient {
  /**
   * 設定ファイルを読み直す。失敗したら前に読めた設定の関数を呼び続けられる。
   * `validate`が誤りの文を返したら、読めた設定も捨てて失敗として扱う
   */
  load(validate?: (config: unknown) => string | null): ConfigVmLoadResult;
  dispose(): void;
}

type Wire = null | boolean | number | string | Wire[] | { [key: string]: Wire };

interface Waiter {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (isObject(value) || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** `niwa`の`"tab.create"`のような名前の関数を、持ち主をthisにして呼ぶ */
function callByPath(root: object, path: string, args: unknown[]): unknown {
  const keys = path.split(".");
  const name = keys.pop();
  let owner: unknown = root;
  for (const key of keys) owner = isObject(owner) ? owner[key] : undefined;
  const fn = isObject(owner) && name !== undefined ? owner[name] : undefined;
  if (typeof fn !== "function") throw new Error(`niwa.${path}はありません`);
  return Reflect.apply(fn, owner, args);
}

export function createConfigVm(open: OpenConfigVm, host: ConfigVmHost): ConfigVmClient {
  const tasks = new Map<number, Waiter>();
  const ids = new WeakMap<object, number>();
  let disposed = false;
  /** 最後に設定の関数へ渡した`niwa`。設定VMの`niwa.*`はこれへ届ける */
  let niwa: object | null = null;
  // 設定VMの関数を、使われなくなったら手放す（選択メニューの項目のように、呼ぶたびに増えるものがあるため）。
  // 閉じた後に回収された関数は、VMごと捨てたので手放すものが無い
  const registry =
    typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry<number>((id) => {
          if (!disposed) vm.release(id);
        })
      : undefined;

  function toWire(value: unknown, seen = new Set<object>()): Wire {
    if (value === null || value === undefined) return null;
    if (typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (value === host.niwa || host.isNiwa?.(value)) {
      niwa = value as object;
      return { $niwa: true };
    }
    if (typeof value === "function") {
      const id = ids.get(value);
      return id === undefined ? null : { $fn: id };
    }
    if (!isObject(value) || seen.has(value)) return null;
    seen.add(value);
    const out: Wire = Array.isArray(value)
      ? value.map((v) => toWire(v, seen))
      : Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, toWire(v, seen)]),
        );
    seen.delete(value);
    return out;
  }

  function fromWire(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(fromWire);
    if (!isObject(value)) return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && typeof value["$fn"] === "number") return revive(value["$fn"]);
    return Object.fromEntries(keys.map((k) => [k, fromWire(value[k])]));
  }

  function revive(id: number): (...args: unknown[]) => unknown {
    const fn = (...args: unknown[]): unknown => outcome(vm.call(id, toWire(args)));
    ids.set(fn, id);
    registry?.register(fn, id);
    return fn;
  }

  /** `{ done }`・`{ error }`を値・例外に、`{ resolved }`・`{ rejected }`・`{ pending }`をPromiseにする */
  function outcome(result: unknown): unknown {
    if (!isObject(result)) throw new Error("設定VMから答えがありません");
    if ("error" in result) throw new Error(String(result["error"]));
    if ("resolved" in result) return Promise.resolve(fromWire(result["resolved"]));
    if ("rejected" in result) return Promise.reject(new Error(String(result["rejected"])));
    if (typeof result["pending"] === "number") {
      const task = result["pending"];
      return new Promise((resolve, reject) => tasks.set(task, { resolve, reject }));
    }
    return fromWire(result["done"]);
  }

  function settle(request: number, ok: boolean, value: unknown): void {
    const finished = vm.settle(request, ok, ok ? toWire(value) : String(value));
    if (!Array.isArray(finished)) return;
    for (const f of finished) {
      if (!isObject(f) || typeof f["task"] !== "number") continue;
      const waiter = tasks.get(f["task"]);
      if (!waiter) continue;
      tasks.delete(f["task"]);
      try {
        waiter.resolve(outcome(f));
      } catch (err) {
        waiter.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  function answer(id: number, method: string, args: unknown): Wire {
    const list = Array.isArray(args) ? args : [];
    if (method === "console") {
      host.log(String(list[0]), String(list[1]));
      return { value: null };
    }
    if (method === "timer.sleep") {
      setTimeout(() => settle(id, true, null), Number(list[0]) || 0);
      return { pending: true };
    }
    if (!method.startsWith("niwa.")) return { error: `${method}には答えられません` };
    try {
      const result = callByPath(
        niwa ?? host.niwa,
        method.slice("niwa.".length),
        list.map(fromWire),
      );
      if (!isThenable(result)) return { value: toWire(result) };
      // 答えはこの呼び出しが返ってから届ける（設定VMを使っている最中に戻らないため）
      void Promise.resolve(result).then(
        (v) => settle(id, true, v),
        (e: unknown) => settle(id, false, e instanceof Error ? e.message : String(e)),
      );
      return { pending: true };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  const vm = open(answer);

  return {
    load(validate) {
      const result = vm.load();
      if (!isObject(result)) return { error: "設定VMから答えがありません" };
      if ("error" in result) return { error: String(result["error"]) };
      const files = Array.isArray(result["files"]) ? result["files"].map(String) : [];
      const config = fromWire(result["config"]);
      const problem = validate?.(config) ?? null;
      if (problem !== null) {
        vm.discard();
        return { error: problem, files };
      }
      vm.commit();
      return { config, files };
    },
    dispose() {
      for (const waiter of tasks.values()) waiter.reject(new Error("設定VMを閉じました"));
      tasks.clear();
      disposed = true;
      vm.dispose();
    },
  };
}
