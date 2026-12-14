// niwa.ui（設定から出すダイアログ・トースト）。画面に出すのはアプリ側（NiwaUiHost）で、ここは設定から来た値を
// 揃えて渡し、答えを設定へ返す形に戻す。設定VMの値は型どおりとは限らないので、文字でないものは文字にする。
// selectの候補は任意の値なので、アプリ側へは表示名だけを渡し、選ばれた位置から元の値を引き戻す。

import {
  flattenUiChildren,
  isUiElement,
  type NiwaUiApi,
  type NiwaUiConfirmOptions,
  type NiwaUiDialogHandle,
  type NiwaUiDialogOptions,
  type NiwaUiDialogResult,
  type UiChild,
  type UiElement,
  type UiFormValues,
  type NiwaUiInputOptions,
  type NiwaUiToastOptions,
  type NiwaUiToastTone,
} from "@niwaterm/config";

/** トーストを出しておく時間(ms)の既定値 */
export const DEFAULT_TOAST_DURATION_MS = 4000;

export interface NiwaUiSelectRequest {
  prompt: string;
  placeholder: string;
  labels: string[];
}

export interface NiwaUiInputRequest {
  prompt: string;
  description: string;
  value: string;
  placeholder: string;
}

export interface NiwaUiConfirmRequest {
  title: string;
  body: string;
  destructive: boolean;
  confirmLabel: string;
}

export interface NiwaUiToastRequest {
  title: string;
  body: string;
  tone: NiwaUiToastTone;
  /** Infinityなら閉じるまで出しておく */
  duration: number;
}

export type NiwaUiDialogKind = "dialog" | "sheet";

export interface NiwaUiDialogRequest {
  kind: NiwaUiDialogKind;
  /** 外枠（kindと同じ種類の部品）。外枠でない木は、それを中身にした外枠へ包んである */
  tree: UiElement;
  /** 入力部品の値が変わった。設定のonChangeへ渡す（失敗は知らせて握る） */
  onChange(values: UiFormValues, name: string): void;
}

/** アプリ側で開いたダイアログ */
export interface NiwaUiDialogControl {
  result: Promise<NiwaUiDialogResult | null>;
  update(tree: UiElement): void;
  close(): void;
}

/** niwa.uiを画面に出す実体。アプリ側が注入する */
export interface NiwaUiHost {
  /** 選ばれた候補の位置。閉じたらnull */
  select(request: NiwaUiSelectRequest): Promise<number | null>;
  input(request: NiwaUiInputRequest): Promise<string | null>;
  confirm(request: NiwaUiConfirmRequest): Promise<boolean>;
  toast(request: NiwaUiToastRequest): void;
  dialog(request: NiwaUiDialogRequest): NiwaUiDialogControl;
}

const TOAST_TONES: readonly NiwaUiToastTone[] = [
  "default",
  "info",
  "success",
  "warning",
  "destructive",
];

/** 文字でない値は文字にする。オブジェクトはJSONで出す（`[object Object]`では見分けられない） */
function text(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return fallback;
  if (typeof value === "object") return JSON.stringify(value) ?? fallback;
  return String(value as number | boolean | bigint | symbol);
}

function labelOf<T>(item: T, format: ((item: T) => string) | undefined): string {
  if (typeof format === "function") return text(format(item));
  return text(item);
}

export function toastRequestOf(opts: NiwaUiToastOptions): NiwaUiToastRequest {
  const tone = TOAST_TONES.includes(opts.tone as NiwaUiToastTone)
    ? (opts.tone as NiwaUiToastTone)
    : "default";
  const duration =
    typeof opts.duration === "number" && opts.duration > 0
      ? opts.duration
      : DEFAULT_TOAST_DURATION_MS;
  return { title: text(opts.title), body: text(opts.body), tone, duration };
}

/** 外枠でない木を、それを中身にした外枠へ包む */
export function dialogRoot(kind: NiwaUiDialogKind, tree: unknown): UiElement {
  if (isUiElement(tree) && (tree.$ui === "dialog" || tree.$ui === "sheet")) return tree;
  return { $ui: kind, props: {}, children: flattenUiChildren(tree as UiChild) };
}

/**
 * 設定VMからダイアログを操る窓口（`niwa.ui.__dialog`）。設定VMとはJSONしかやりとりできず、
 * ハンドル（関数を持つオブジェクト）を返せないので、設定VMの側（prelude.js）が番号でこれを呼んでハンドルを組み立てる
 */
export interface NiwaUiDialogBridge {
  open(kind: NiwaUiDialogKind, tree: unknown, opts?: NiwaUiDialogOptions): number;
  result(id: number): Promise<NiwaUiDialogResult | null>;
  update(id: number, tree: unknown): void;
  close(id: number): void;
}

export type NiwaUiApiWithBridge = NiwaUiApi & { __dialog: NiwaUiDialogBridge };

/** hostが無い（Electrobun版）ときは何も出さず、答えなしで返す */
export function createNiwaUi(
  host: NiwaUiHost | undefined,
  log: (message: string) => void,
): NiwaUiApiWithBridge {
  const unsupported = (name: string) => log(`niwa.ui.${name}はこの版では使えません`);
  const open = (
    kind: NiwaUiDialogKind,
    tree: unknown,
    opts?: NiwaUiDialogOptions,
  ): NiwaUiDialogHandle => {
    if (!host) {
      unsupported(kind);
      return { result: Promise.resolve(null), update() {}, close() {} };
    }
    const onChange = opts?.onChange;
    const report = (err: unknown) => log(`niwa.ui.${kind}のonChangeが失敗しました: ${String(err)}`);
    const control = host.dialog({
      kind,
      tree: dialogRoot(kind, tree),
      onChange(values, name) {
        if (typeof onChange !== "function") return;
        try {
          const ret: unknown = onChange(values, name);
          if (ret instanceof Promise) ret.catch(report);
        } catch (err) {
          report(err);
        }
      },
    });
    return {
      result: control.result,
      update: (next) => control.update(dialogRoot(kind, next)),
      close: () => control.close(),
    };
  };
  const opened = new Map<number, NiwaUiDialogHandle>();
  let nextId = 1;
  const bridge: NiwaUiDialogBridge = {
    open(kind, tree, opts) {
      const id = nextId++;
      const handle = open(kind === "sheet" ? "sheet" : "dialog", tree, opts);
      opened.set(id, handle);
      void handle.result.finally(() => opened.delete(id));
      return id;
    },
    result: (id) => opened.get(id)?.result ?? Promise.resolve(null),
    update: (id, tree) => opened.get(id)?.update(tree as UiElement),
    close: (id) => opened.get(id)?.close(),
  };
  return {
    __dialog: bridge,
    dialog: (tree, opts) => open("dialog", tree, opts),
    sheet: (tree, opts) => open("sheet", tree, opts),
    async select(items, opts) {
      if (!host) {
        unsupported("select");
        return null;
      }
      const list = Array.isArray(items) ? [...items] : [];
      if (list.length === 0) return null;
      // formatは設定の関数で、呼んでいる設定の処理（このselectを呼んだもの）が設定VMへ戻ってからでないと呼べない
      // （nsh版の設定VMは1度に1つの呼び出ししか受けない）。そこで次のタスクまで待ってから表示名を作る
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const index = await host.select({
        prompt: text(opts?.prompt),
        placeholder: text(opts?.placeholder, "絞り込む..."),
        labels: list.map((item) => labelOf(item, opts?.format)),
      });
      return index === null ? null : (list[index] ?? null);
    },
    async input(opts?: NiwaUiInputOptions) {
      if (!host) {
        unsupported("input");
        return null;
      }
      return host.input({
        prompt: text(opts?.prompt),
        description: text(opts?.description),
        value: text(opts?.default),
        placeholder: text(opts?.placeholder),
      });
    },
    async confirm(opts: NiwaUiConfirmOptions) {
      if (!host) {
        unsupported("confirm");
        return false;
      }
      return host.confirm({
        title: text(opts?.title),
        body: text(opts?.body),
        destructive: opts?.tone === "destructive",
        confirmLabel: text(opts?.confirmLabel, "実行"),
      });
    },
    toast(opts) {
      if (!host) {
        unsupported("toast");
        return;
      }
      host.toast(toastRequestOf(opts ?? { title: "" }));
    },
  };
}
