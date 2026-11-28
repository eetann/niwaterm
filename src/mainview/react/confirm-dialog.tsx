// 破壊的操作（タブ再起動・Board削除等）向けの確認ダイアログ。
// キーバインド起点でもサイドバーの右クリック起点でも使うため、y/n（Escでキャンセル）の
// キー操作とボタンのクリック、どちらでも完結できるようにしてある。選択肢のチェックボックスも
// 同じ理由で、それぞれに割り当てた1文字のキーで切り替えられる。
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

/** 実行と一緒に選ばせる追加のオプション */
export interface ConfirmDialogOption {
  id: string;
  label: string;
  description?: string;
  /** 切り替え用の1文字のキー（小文字）。y/nとは重ねない */
  shortcut: string;
  /** 開いた時点で選択しておくか。省略時は未選択 */
  defaultChecked?: boolean;
}

/** 選択肢のidごとの選択状態 */
export type ConfirmDialogChecked = Record<string, boolean>;

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  /** 取り返しのつかない操作。見出しへ警告アイコンを出して、他の確認と一目で区別できるようにする */
  danger?: boolean;
  options?: ConfirmDialogOption[];
  onConfirm: (checked: ConfirmDialogChecked) => void;
  onCancel: () => void;
}

function initialChecked(options: ConfirmDialogOption[] | undefined): ConfirmDialogChecked {
  return Object.fromEntries((options ?? []).map((o) => [o.id, o.defaultChecked === true]));
}

export function ConfirmDialog({
  open,
  title,
  description,
  danger,
  options,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [checked, setChecked] = useState<ConfirmDialogChecked>(() => initialChecked(options));
  const [prevOpen, setPrevOpen] = useState(open);
  // 前回開いたときの選択を持ち越すと、強制削除のような選択肢が知らないうちに付いたままになる
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setChecked(initialChecked(options));
  }

  const toggle = (id: string) => setChecked((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onKeyDown={(e) => {
          // stopPropagationしないと、このイベントがdocumentまでbubbleして
          // mainview/index.tsのグローバルkeydownリスナーにも届いてしまう。そちらの
          // confirmDialogOpenガードはReactのstate反映と同期しているとは限らず
          // （onCancel内でconfirmDialogOpenをfalseにした直後に同じイベントが
          // documentへ到達しガードをすり抜ける）、押したキーがPTYへの入力として
          // 漏れる。ここで止めて二重処理を防ぐ。
          // ボタンにフォーカスがあってもkeydownはここまでbubbleしてくるので、
          // y/nはボタン追加後もそのまま効く
          e.stopPropagation();
          const key = e.key.toLowerCase();
          if (key === "y") {
            e.preventDefault();
            onConfirm(checked);
          } else if (key === "n") {
            e.preventDefault();
            onCancel();
          } else {
            const option = options?.find((o) => o.shortcut === key);
            if (option) {
              e.preventDefault();
              toggle(option.id);
            }
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {danger && <AlertTriangle aria-hidden className="size-4 shrink-0 text-warning" />}
            {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {options && options.length > 0 && (
          <div className="flex flex-col gap-2">
            {options.map((option) => (
              <label key={option.id} className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  // Radixのフォーカストラップが最初のtabbableへ自動フォーカスするため、
                  // 選択肢をtab移動から外してキャンセルボタンへ初期フォーカスを落とす
                  tabIndex={-1}
                  className="mt-0.5"
                  checked={checked[option.id] === true}
                  onCheckedChange={() => toggle(option.id)}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-1.5">
                    {option.label}
                    <Kbd>{option.shortcut}</Kbd>
                  </span>
                  {option.description && (
                    <span className="text-xs text-muted-foreground">{option.description}</span>
                  )}
                </span>
              </label>
            ))}
          </div>
        )}
        {/*
          対応キーはボタン内のKbdで示す（別行のヒント文は持たない）。Escでのキャンセルは
          ダイアログ共通の作法なので明示しない。
          キャンセルをDOM上で先に置く理由: Radixのフォーカストラップは最初のtabbableへ
          自動フォーカスするため、Enter/Spaceの誤爆が「実行」ではなくキャンセル側に落ちる
        */}
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onCancel}>
            <Kbd>n</Kbd>
            キャンセル
          </Button>
          <Button variant="destructive" size="sm" onClick={() => onConfirm(checked)}>
            <Kbd className="bg-current/20 text-inherit">y</Kbd>
            実行
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
