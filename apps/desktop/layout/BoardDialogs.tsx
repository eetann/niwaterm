// ウィンドウに出すダイアログ（名前などの入力欄・候補の選択・確認・コマンドパレット・コマンドテンプレート）。
// キーバインド・パレット・タブバー・サイドバーから開き、閉じたら端末へフォーカスを返す。

import { type KeybindAction, resolveBoardPhase, type ShellProfile } from "@niwaterm/config";
import { effect, type InputRef, keymap, signal, Text, untracked, View as Box } from "nsh";
import { AppInfo } from "niwaterm-native";
import { Command, Dialog, Input } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { basename } from "path";
import { resolveWorktreeInputPath } from "../../../packages/core/board-worktree";
import type {
  CommandTemplateAction,
  PreparedCommandTemplate,
} from "../../../packages/core/command-template";
import { resolveShellProfileCommand } from "../../../packages/core/shell-profiles";
import { shortcutLabelForAction } from "../../../packages/core/shortcut-label";
import { buildSidebarWorkspaceItems } from "../../../packages/core/sidebar-props";
import { commandTemplateContextOf } from "../../../packages/core/tab-context";
import { buildWorktreeRemoveInvocation } from "../../../packages/core/worktree-remove-command";
import type { NiwaUiInputRequest, NiwaUiSelectRequest } from "../../../packages/core/niwa-ui";
import type { AppConfig } from "../config/app-config";
import { hostPlatform } from "../host-platform";
import { remoteHostContext } from "../server/host-context";
import { copyToClipboard } from "../terminal/clipboard";
import { CommandPalette } from "../ui/command-palette";
import { buildPaletteItems, type PaletteItem } from "../ui/command-palette-items";
import { CommandTemplateDialog } from "../ui/command-template-dialog";
import { ConfigSummaryDialog } from "../ui/config-summary-dialog";
import { type ConfirmChecked, ConfirmDialog, type ConfirmRequest } from "../ui/confirm-dialog";
import type { AppState } from "./app-state";
import { WORKSPACES_VIEW_ID } from "./Sidebar";
import { INPUT_SELECTION } from "../ui/input-selection";

/** キーバインド・パレットから頼まれる、ダイアログを開く操作。対象はフォーカス中のウィンドウ */
export type UiRequest =
  | { kind: "rename"; target: "tab" | "board" | "workspace"; id: string }
  | { kind: "commandPalette" }
  | { kind: "pickBoardPhase"; boardId: string }
  | { kind: "moveBoardToWorkspace"; boardId: string }
  | { kind: "setBoardWorktree"; boardId: string }
  | { kind: "removeBoardWorktree"; boardId: string; worktreePath: string }
  | { kind: "showConfig" }
  | { kind: "commandTemplate"; templateId: string }
  | {
      kind: "confirm";
      request: ConfirmRequest;
      /** 実行を選んだら選択肢の状態、キャンセル・閉じたらnull */
      onResult(checked: ConfirmChecked | null): void;
    }
  | {
      kind: "select";
      request: NiwaUiSelectRequest;
      /** 選ばれた候補の位置。閉じたらnull */
      onResult(index: number | null): void;
    }
  | {
      kind: "input";
      request: NiwaUiInputRequest;
      /** 確定した文字。閉じたらnull */
      onResult(value: string | null): void;
    };

type PaletteAction = Exclude<KeybindAction, "command-palette">;

/** 1行の入力欄 */
interface Prompt {
  title: string;
  description: string;
  /** テストが欄を探すid */
  testID: string;
  value: string;
  placeholder?: string;
  onCommit(value: string): void;
  /** 確定せずに閉じた（ほかの入力欄に差し替えられたときも） */
  onCancel?(): void;
}

/** 候補から1つ選ぶ一覧 */
interface Picker {
  title: string;
  items: { id: string; label: string; checked?: boolean }[];
  placeholder?: string;
  onPick(id: string): void;
  /** 選ばずに閉じた（ほかの一覧に差し替えられたときも） */
  onCancel?(): void;
}

/** 開いている確認 */
interface OpenConfirm {
  request: ConfirmRequest;
  onResult(checked: ConfirmChecked | null): void;
}

/** 入力欄を開いているコマンドテンプレート */
interface OpenTemplate {
  id: string;
  /** 送り先のタブ（開いたときにフォーカスしていたタイルのアクティブなタブ） */
  tabId: string | null;
  /** 選択肢を取り寄せている間はnull */
  template: PreparedCommandTemplate | null;
}

const RENAME_TITLES = {
  tab: "タブの名前を変更",
  board: "Boardの名前を変更",
  workspace: "ワークスペースの名前を変更",
} as const;

/** フェーズの候補の「解除」。フェーズのidと重ならない */
const CLEAR_PHASE_ID = " clear";

export interface BoardDialogsOptions {
  app: AppState;
  config?: AppConfig;
  shellProfiles?: () => ShellProfile[];
  /** フォーカス中のタイルの端末へ入力を戻す */
  refocus(): void;
  /** パレットで選ばれたキーバインドのアクションを行う */
  runAction?: (action: PaletteAction) => void;
}

export interface BoardDialogs {
  /** 頼まれたダイアログを開く */
  open(request: UiRequest): void;
  /** 確認を出し、実行を選んだら選択肢の状態、キャンセルならnullを返す */
  confirm(request: ConfirmRequest): Promise<ConfirmChecked | null>;
  /** ダイアログを描く部品。ウィンドウの中身の最後に置く */
  View: () => JSX.Element;
}

export function useBoardDialogs(options: BoardDialogsOptions): BoardDialogs {
  const { app, refocus } = options;
  const prompt = signal<Prompt | null>(null);
  const promptInput = signal<InputRef | null>(null);
  const picker = signal<Picker | null>(null);
  const paletteOpen = signal(false);
  const templateDialog = signal<OpenTemplate | null>(null);
  const configOpen = signal(false);
  const confirmState = signal<OpenConfirm | null>(null);

  /** Boardの表示名（サイドバーと同じ）・所属ワークスペース */
  const boardInfo = (boardId: string) => {
    const v = app.view();
    for (const workspace of buildSidebarWorkspaceItems(v.workspaces, v.activeWorkspaceId, [], [])) {
      const board = workspace.boards.find((b) => b.boardId === boardId);
      if (board) return { board, workspace };
    }
    return null;
  };

  const closePrompt = (commit: boolean) => {
    const current = prompt();
    if (!current) return;
    prompt.set(null);
    if (commit) current.onCommit(current.value.trim());
    else current.onCancel?.();
    refocus();
  };
  // 入力欄にフォーカスがある間、DialogはEscを入力欄に譲るので、1回目のEscで閉じない。開いている間だけ割り当てる
  effect(() => {
    if (prompt() === null) return;
    return keymap.bind("escape", () => closePrompt(false), { when: "always", overFocused: true });
  });
  const closeConfirm = (checked: ConfirmChecked | null) => {
    const current = confirmState();
    if (!current) return;
    confirmState.set(null);
    refocus();
    current.onResult(checked);
  };
  const openConfirm = (request: ConfirmRequest, onResult: OpenConfirm["onResult"]) => {
    // 前の確認が開いたままなら、キャンセルとして閉じてから出す
    confirmState()?.onResult(null);
    confirmState.set({ request, onResult });
  };
  const confirm = (request: ConfirmRequest) =>
    new Promise<ConfirmChecked | null>((resolve) => openConfirm(request, resolve));

  /** 選ばずに閉じる */
  const closePicker = () => {
    const current = picker();
    if (current === null) return;
    picker.set(null);
    refocus();
    current.onCancel?.();
  };
  /** 開いている入力欄・一覧はキャンセルとして閉じてから出す */
  const showPrompt = (next: Prompt) => {
    untracked(prompt)?.onCancel?.();
    prompt.set(next);
  };
  const showPicker = (next: Picker) => {
    untracked(picker)?.onCancel?.();
    picker.set(next);
  };

  const openRename = (target: "tab" | "board" | "workspace", id: string) => {
    const m = app.manager;
    const v = app.view();
    let name: string;
    if (target === "tab") name = v.tabNames[id] ?? id;
    else if (target === "board") name = boardInfo(id)?.board.label ?? id;
    else {
      const items = buildSidebarWorkspaceItems(v.workspaces, v.activeWorkspaceId, [], []);
      name = items.find((w) => w.workspaceId === id)?.label ?? id;
    }
    showPrompt({
      title: RENAME_TITLES[target],
      description: "空のまま確定すると既定の名前へ戻ります。",
      testID: `rename-${target}-input`,
      value: name,
      onCommit: (value) => {
        if (target === "tab") m.setTabName(id, value);
        else if (target === "board") m.setBoardName(id, value);
        else m.setWorkspaceName(id, value);
      },
    });
  };

  const openPhasePicker = (boardId: string) => {
    const phases = options.config?.resolved().board.phases ?? [];
    const info = boardInfo(boardId);
    if (!info) return;
    const current = info.board.phase?.value ?? null;
    showPicker({
      title: `Board「${info.board.label}」のフェーズ`,
      items: [
        ...phases.map((phase) => ({
          id: phase.id,
          label: phase.label,
          checked: phase.id === current,
        })),
        // 候補から消えた値が付いていても、今の状態が読み取れるよう並べておく
        ...(current !== null && !phases.some((phase) => phase.id === current)
          ? [{ id: current, label: resolveBoardPhase(phases, current).label, checked: true }]
          : []),
        { id: CLEAR_PHASE_ID, label: "フェーズを外す" },
      ],
      onPick: (id) => app.manager.setBoardPhase(boardId, id === CLEAR_PHASE_ID ? null : id),
    });
  };

  const openMoveBoardPicker = (boardId: string) => {
    const info = boardInfo(boardId);
    if (!info) return;
    const v = app.view();
    const targets = buildSidebarWorkspaceItems(v.workspaces, v.activeWorkspaceId, [], []).filter(
      (w) => w.workspaceId !== info.workspace.workspaceId,
    );
    if (targets.length === 0) return;
    showPicker({
      title: `Board「${info.board.label}」の移動先`,
      items: targets.map((w) => ({ id: w.workspaceId, label: w.label })),
      onPick: (workspaceId) => app.manager.moveBoardToWorkspace(boardId, workspaceId),
    });
  };

  // 相対パスは、初期値と同じそのBoardのフォーカス中タブのcwdを起点に解決する
  const openWorktreePrompt = (boardId: string) => {
    const m = app.manager;
    const cwd = m.getBoardFocusedCwd(boardId);
    showPrompt({
      title: "Boardに紐づくワークツリーを設定",
      description:
        "空のまま確定すると紐づけを解除します。相対パスはこのBoardのカレントディレクトリ起点で解決します。",
      testID: "board-worktree-input",
      value: m.getBoardWorktreePath(boardId) ?? cwd ?? "",
      onCommit: (value) => {
        const resolved =
          value === ""
            ? null
            : resolveWorktreeInputPath(
                value,
                cwd,
                m.getBoardFocusedShell(boardId),
                // 接続先のBoardのパスは、接続先のOSのパスとして組む
                remoteHostContext()?.platform ?? hostPlatform(),
              );
        m.setBoardWorktreePath(boardId, resolved);
      },
    });
  };

  // 削除の本体（ガード判定・フック・Boardを閉じる）はCLIにしか無いので、ポップアップでCLIを走らせる。
  // 消せなかった理由やフックの出力を読めるよう、終わっても閉じない
  const removeWorktree = (worktreePath: string, checked: ConfirmChecked) => {
    // ポップアップは表示中のホストで動くので、そのホストのniwaterm CLIの名前で組む
    const variant = remoteHostContext()?.appVariant ?? AppInfo.variant();
    const invocation = buildWorktreeRemoveInvocation(variant, worktreePath, {
      deleteBranch: checked["deleteBranch"] === true,
      force: checked["force"] === true,
    });
    if (!invocation) {
      console.error(`[worktree] 削除のコマンドを組み立てられません: ${worktreePath}`);
      return;
    }
    if (app.manager.snapshot().workspace.popup !== null) {
      console.error("[worktree] ポップアップが開いているので削除できません");
      return;
    }
    app.manager.openPopup({ ...invocation, holdOnExit: true });
  };
  const openRemoveWorktree = (worktreePath: string) =>
    openConfirm(
      {
        title: `ワークツリー「${basename(worktreePath)}」を削除しますか？`,
        description: `${worktreePath} をポップアップのniwa worktree removeで削除し、このワークツリーのBoardも閉じます。`,
        danger: true,
        okLabel: "削除",
        options: [
          // ワークツリーを消すのは作業を終えたときなので、ブランチも一緒に片付けるのを初期値にする
          { id: "deleteBranch", label: "ブランチも削除する", shortcut: "b", defaultChecked: true },
          {
            id: "force",
            label: "強制的に削除する",
            description: "未コミットの変更・未pushのコミット・ロックがあっても削除します",
            shortcut: "f",
          },
        ],
      },
      (checked) => {
        if (checked) removeWorktree(worktreePath, checked);
      },
    );

  const paletteItems = () => {
    const config = options.config?.resolved();
    const v = app.view();
    const customViews = config?.customViews ?? [];
    return buildPaletteItems({
      shellProfiles: options.shellProfiles?.() ?? [],
      sidebarViews:
        customViews.length > 0
          ? [{ id: WORKSPACES_VIEW_ID, name: "Workspaces" }, ...customViews]
          : [],
      boardPhases: config?.board.phases ?? [],
      workspaces: buildSidebarWorkspaceItems(v.workspaces, v.activeWorkspaceId, [], []),
      commandTemplates: config?.commandTemplates.resolved() ?? [],
      shortcutLabelFor: (action) =>
        config ? shortcutLabelForAction(config.keybindings, action) : undefined,
    });
  };
  const closePalette = () => {
    if (!paletteOpen()) return;
    paletteOpen.set(false);
    refocus();
  };

  const openTemplate = (id: string) => {
    const handle = options.config?.resolved().commandTemplates;
    if (!handle) return;
    const m = app.manager;
    const tileId = m.getFocusedTileId();
    const tabId = tileId === null ? null : m.getActiveTabId(tileId);
    templateDialog.set({ id, tabId, template: null });
    handle.prepare(id, commandTemplateContextOf(m, tabId)).then(
      (template) => {
        const current = templateDialog();
        if (current?.id !== id) return;
        if (template === null) templateDialog.set(null);
        else templateDialog.set({ ...current, template });
      },
      (err: unknown) => {
        console.error(`[commandTemplates] ${id}の選択肢を作れませんでした: ${String(err)}`);
        templateDialog.set(null);
      },
    );
  };
  const closeTemplate = () => {
    if (templateDialog() === null) return;
    templateDialog.set(null);
    refocus();
  };
  // 手で貼り付けたときと同じ経路で入れ、シェルのブラケットペーストに囲ませる。
  // 実行のEnterは囲みの外から別に送る
  const submitTemplate = (values: Record<string, string>, action: CommandTemplateAction) => {
    const current = templateDialog();
    const handle = options.config?.resolved().commandTemplates;
    if (!current || !handle) return;
    Promise.resolve(handle.submit(current.id, values)).then(
      (result) => {
        if (!result.ok) {
          console.error(`[commandTemplates] ${current.id}: ${result.error}`);
          return;
        }
        // 答えを待つ間に閉じた・別のテンプレートを開いたなら、送らない
        if (templateDialog() !== current) return;
        closeTemplate();
        if (action === "copy") {
          copyToClipboard(result.text);
          return;
        }
        if (current.tabId === null) return;
        app.manager.handlePaste(current.tabId, result.text);
        if (action === "run") app.manager.handleInput(current.tabId, "\r");
      },
      (err: unknown) => {
        console.error(`[commandTemplates] ${current.id}を組み立てられませんでした: ${String(err)}`);
      },
    );
  };

  const open = (request: UiRequest) => {
    switch (request.kind) {
      case "rename":
        openRename(request.target, request.id);
        return;
      case "commandPalette":
        paletteOpen.set(true);
        return;
      case "pickBoardPhase":
        openPhasePicker(request.boardId);
        return;
      case "moveBoardToWorkspace":
        openMoveBoardPicker(request.boardId);
        return;
      case "setBoardWorktree":
        openWorktreePrompt(request.boardId);
        return;
      case "removeBoardWorktree":
        openRemoveWorktree(request.worktreePath);
        return;
      case "showConfig":
        if (options.config) configOpen.set(true);
        return;
      case "commandTemplate":
        openTemplate(request.templateId);
        return;
      case "confirm":
        openConfirm(request.request, request.onResult);
        return;
      case "select":
        showPicker({
          title: request.request.prompt,
          placeholder: request.request.placeholder,
          items: request.request.labels.map((label, i) => ({ id: String(i), label })),
          onPick: (id) => request.onResult(Number(id)),
          onCancel: () => request.onResult(null),
        });
        return;
      case "input":
        showPrompt({
          title: request.request.prompt,
          description: request.request.description,
          testID: "niwa-ui-input",
          value: request.request.value,
          placeholder: request.request.placeholder || undefined,
          onCommit: (value) => request.onResult(value),
          onCancel: () => request.onResult(null),
        });
        return;
    }
  };

  const runPaletteItem = (item: PaletteItem) => {
    closePalette();
    const m = app.manager;
    const run = item.run;
    // 端末へフォーカスを戻し終えてから行う。入力欄のようにフォーカスを取る操作が、
    // 戻ってきたフォーカスに奪われないようにする
    setTimeout(() => {
      switch (run.kind) {
        case "action":
          options.runAction?.(run.action);
          return;
        case "shellProfile": {
          const tileId = m.getFocusedTileId();
          const resolved = resolveShellProfileCommand(
            options.shellProfiles?.() ?? [],
            run.shellProfileId,
          );
          if (tileId === null) return;
          if (resolved.ok) m.newTab(tileId, resolved.command);
          else console.error(`[layout] ${resolved.error}`);
          return;
        }
        case "board":
          m.switchWorkspace(run.workspaceId);
          m.switchBoard(run.boardId);
          return;
        case "workspace":
          m.switchWorkspace(run.workspaceId);
          return;
        case "template":
          openTemplate(run.templateId);
          return;
      }
    }, 0);
  };

  const View = () => (
    <>
      <If when={paletteOpen()}>
        {() => (
          <CommandPalette items={paletteItems} onSelect={runPaletteItem} onDismiss={closePalette} />
        )}
      </If>
      <If when={templateDialog() !== null}>
        {() => (
          <CommandTemplateDialog
            template={() => templateDialog()?.template ?? null}
            modKeyLabel={hostPlatform() === "darwin" ? "Cmd" : "Ctrl"}
            onSubmit={submitTemplate}
            onCancel={closeTemplate}
          />
        )}
      </If>
      <If when={configOpen() ? options.config : null}>
        {(config) => (
          <ConfigSummaryDialog
            summary={() => config().summary()}
            onClose={() => {
              configOpen.set(false);
              refocus();
            }}
          />
        )}
      </If>
      <If when={picker()}>
        {(current) => (
          <Dialog
            animation="none"
            class="mx-auto mt-24 mb-auto w-96 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel={current().title}
            onOpenChange={(e) => {
              if (!e.open) closePicker();
            }}
          >
            <If when={current().title !== ""}>
              {() => (
                <Text class="px-3 pt-3 text-sm text-popover-foreground">{current().title}</Text>
              )}
            </If>
            <Command
              autoFocus
              placeholder={current().placeholder ?? "絞り込む..."}
              accessibilityLabel="候補"
              items={current().items}
              searchBarClass="border-b border-border px-3 py-2"
              searchClass={`text-sm text-popover-foreground ${INPUT_SELECTION}`}
              listClass="max-h-72 p-1"
              itemClass="cursor-pointer rounded-sm px-2 py-1.5 text-sm text-popover-foreground focus:bg-accent checked:text-primary"
              onSelect={(e) => {
                const onPick = current().onPick;
                picker.set(null);
                refocus();
                onPick(e.id);
              }}
              onCancel={() => closePicker()}
            />
          </Dialog>
        )}
      </If>
      <If when={confirmState()}>
        {(current) => (
          <ConfirmDialog
            {...current().request}
            onConfirm={(checked) => closeConfirm(checked)}
            onCancel={() => closeConfirm(null)}
          />
        )}
      </If>
      <If when={prompt()}>
        {(current) => (
          <Dialog
            animation="none"
            class="m-auto w-80 gap-2 rounded-lg border border-border bg-popover p-4 shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel={current().title}
            onOpenChange={(e) => {
              if (!e.open) closePrompt(false);
            }}
            // autoFocusだけでは、キーバインドで開いたときに入力欄へフォーカスが移らないことがある（Windows）。
            // 出終わってからもう一度フォーカスする
            onOpen={() => {
              const input = promptInput();
              input?.focus();
              input?.setSelection(0, current().value.length);
            }}
          >
            <If when={current().title !== ""}>
              {() => <Text class="text-sm text-popover-foreground">{current().title}</Text>}
            </If>
            <If when={current().description !== ""}>
              {() => <Text class="text-xs text-muted-foreground">{current().description}</Text>}
            </If>
            <Input
              ref={(ref) => promptInput.set(ref)}
              testID={current().testID}
              class={`h-8 rounded-md border border-input px-2 text-sm text-foreground ${INPUT_SELECTION}`}
              defaultValue={current().value}
              placeholder={current().placeholder}
              autoFocus
              selectTextOnFocus
              onChange={(e) => prompt.set({ ...current(), value: e.value })}
              onSubmit={() => closePrompt(true)}
            />
            <Box class="flex-row justify-end gap-2 pt-2">
              <Box
                testID="prompt-cancel"
                class="cursor-pointer h-8 justify-center rounded-md border border-input px-3 hover:bg-accent"
                accessibilityLabel="キャンセル"
                onPress={() => closePrompt(false)}
              >
                <Text class="text-sm text-popover-foreground">キャンセル</Text>
              </Box>
              <Box
                testID="prompt-ok"
                class="cursor-pointer h-8 justify-center rounded-md border border-primary bg-primary px-3"
                accessibilityLabel="確定"
                onPress={() => closePrompt(true)}
              >
                <Text class="text-sm text-primary-foreground">確定</Text>
              </Box>
            </Box>
          </Dialog>
        )}
      </If>
    </>
  );

  return { open, confirm, View };
}

/** 開かれる前に差し替えられた頼みを、キャンセルとして答える（答えを待っている設定の処理を止めない） */
export function cancelUiRequest(request: UiRequest): void {
  if (request.kind === "confirm" || request.kind === "select" || request.kind === "input") {
    request.onResult(null);
  }
}
