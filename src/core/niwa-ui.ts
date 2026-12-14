// niwa.ui（設定から出すダイアログ・トースト）。画面に出すのはアプリ側（NiwaUiHost）で、ここは設定から来た値を
// 揃えて渡し、答えを設定へ返す形に戻す。設定VMの値は型どおりとは限らないので、文字でないものは文字にする。
// selectの候補は任意の値なので、アプリ側へは表示名だけを渡し、選ばれた位置から元の値を引き戻す。

import type {
  NiwaUiApi,
  NiwaUiConfirmOptions,
  NiwaUiInputOptions,
  NiwaUiToastOptions,
  NiwaUiToastTone,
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

/** niwa.uiを画面に出す実体。アプリ側が注入する */
export interface NiwaUiHost {
  /** 選ばれた候補の位置。閉じたらnull */
  select(request: NiwaUiSelectRequest): Promise<number | null>;
  input(request: NiwaUiInputRequest): Promise<string | null>;
  confirm(request: NiwaUiConfirmRequest): Promise<boolean>;
  toast(request: NiwaUiToastRequest): void;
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

/** hostが無い（Electrobun版）ときは何も出さず、答えなしで返す */
export function createNiwaUi(
  host: NiwaUiHost | undefined,
  log: (message: string) => void,
): NiwaUiApi {
  const unsupported = (name: string) => log(`niwa.ui.${name}はこの版では使えません`);
  return {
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
