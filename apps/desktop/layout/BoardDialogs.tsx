// ウィンドウに出すダイアログ（名前などの入力欄・候補の選択・コマンドパレット・コマンドテンプレート）。
// キーバインド・パレット・タブバー・サイドバーから開き、閉じたら端末へフォーカスを返す。

import { type KeybindAction, resolveBoardPhase, type ShellProfile } from "@niwaterm/config";
import { Clipboard, effect, type InputRef, keymap, signal, Text, View as Box } from "nsh";
import { AppInfo } from "niwaterm-native";
import { Checkbox, Command, Dialog, Input } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { basename } from "path";
import { resolveWorktreeInputPath } from "../../../src/core/board-worktree";
import type {
  CommandTemplateAction,
  PreparedCommandTemplate,
} from "../../../src/core/command-template";
import { resolveShellProfileCommand } from "../../../src/core/shell-profiles";
import { shortcutLabelForAction } from "../../../src/core/shortcut-label";
import { buildSidebarWorkspaceItems } from "../../../src/core/sidebar-props";
import { commandTemplateContextOf } from "../../../src/core/tab-context";
import { buildWorktreeRemoveInvocation } from "../../../src/core/worktree-remove-command";
import type { AppConfig } from "../config/app-config";
import { hostPlatform } from "../host-platform";
import { CommandPalette } from "../ui/command-palette";
import { buildPaletteItems, type PaletteItem } from "../ui/command-palette-items";
import { CommandTemplateDialog } from "../ui/command-template-dialog";
import { Check, Icon } from "../ui/icons";
import { ConfigSummaryDialog } from "../ui/config-summary-dialog";
import type { AppState } from "./app-state";
import { WORKSPACES_VIEW_ID } from "./Sidebar";

/** キーバインド・パレットから頼まれる、ダイアログを開く操作。対象はフォーカス中のウィンドウ */
export type UiRequest =
  | { kind: "rename"; target: "tab" | "board" | "workspace"; id: string }
  | { kind: "commandPalette" }
  | { kind: "pickBoardPhase"; boardId: string }
  | { kind: "moveBoardToWorkspace"; boardId: string }
  | { kind: "setBoardWorktree"; boardId: string }
  | { kind: "removeBoardWorktree"; boardId: string; worktreePath: string }
  | { kind: "showConfig" };

type PaletteAction = Exclude<KeybindAction, "command-palette">;

/** 1行の入力欄 */
interface Prompt {
  title: string;
  description: string;
  /** テストが欄を探すid */
  testID: string;
  value: string;
  onCommit(value: string): void;
}

/** 候補から1つ選ぶ一覧 */
interface Picker {
  title: string;
  items: { id: string; label: string; checked?: boolean }[];
  onPick(id: string): void;
}

/** ワークツリーの削除の確認 */
interface RemoveWorktree {
  worktreePath: string;
  deleteBranch: boolean;
  force: boolean;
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
  /** ダイアログを描く部品。ウィンドウの中身の最後に置く */
  View: () => JSX.Element;
}

function RemoveOption(props: {
  testID: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Checkbox
      testID={props.testID}
      class="flex-row items-center gap-2"
      indicatorClass="size-4 items-center justify-center rounded-sm border border-input checked:border-primary"
      indicator={props.checked ? <Icon icon={Check} color="primary" size={12} /> : undefined}
      checked={props.checked}
      onChange={(e) => props.onChange(e.checked)}
    >
      <Text class="text-sm text-popover-foreground">{props.label}</Text>
    </Checkbox>
  );
}

export function useBoardDialogs(options: BoardDialogsOptions): BoardDialogs {
  const { app, refocus } = options;
  const prompt = signal<Prompt | null>(null);
  const promptInput = signal<InputRef | null>(null);
  const picker = signal<Picker | null>(null);
  const paletteOpen = signal(false);
  const templateDialog = signal<OpenTemplate | null>(null);
  const configOpen = signal(false);
  const removeWorktree = signal<RemoveWorktree | null>(null);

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
    refocus();
  };
  // 入力欄にフォーカスがある間、DialogはEscを入力欄に譲るので、1回目のEscで閉じない。開いている間だけ割り当てる
  effect(() => {
    if (prompt() === null) return;
    return keymap.bind("escape", () => closePrompt(false), { when: "always", overFocused: true });
  });
  const closePicker = () => {
    if (picker() === null) return;
    picker.set(null);
    refocus();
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
    prompt.set({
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
    picker.set({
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
    picker.set({
      title: `Board「${info.board.label}」の移動先`,
      items: targets.map((w) => ({ id: w.workspaceId, label: w.label })),
      onPick: (workspaceId) => app.manager.moveBoardToWorkspace(boardId, workspaceId),
    });
  };

  // 相対パスは、初期値と同じそのBoardのフォーカス中タブのcwdを起点に解決する
  const openWorktreePrompt = (boardId: string) => {
    const m = app.manager;
    const cwd = m.getBoardFocusedCwd(boardId);
    prompt.set({
      title: "Boardに紐づくワークツリーを設定",
      description:
        "空のまま確定すると紐づけを解除します。相対パスはこのBoardのカレントディレクトリ起点で解決します。",
      testID: "board-worktree-input",
      value: m.getBoardWorktreePath(boardId) ?? cwd ?? "",
      onCommit: (value) => {
        const resolved =
          value === ""
            ? null
            : resolveWorktreeInputPath(value, cwd, m.getBoardFocusedShell(boardId), hostPlatform());
        m.setBoardWorktreePath(boardId, resolved);
      },
    });
  };

  // 削除の本体（ガード判定・フック・Boardを閉じる）はCLIにしか無いので、ポップアップでCLIを走らせる。
  // 消せなかった理由やフックの出力を読めるよう、終わっても閉じない
  const closeRemoveWorktree = (run: boolean) => {
    const current = removeWorktree();
    if (!current) return;
    removeWorktree.set(null);
    if (!run) {
      refocus();
      return;
    }
    const invocation = buildWorktreeRemoveInvocation(AppInfo.variant(), current.worktreePath, {
      deleteBranch: current.deleteBranch,
      force: current.force,
    });
    if (!invocation) {
      console.error(`[worktree] 削除のコマンドを組み立てられません: ${current.worktreePath}`);
      refocus();
      return;
    }
    if (app.manager.openPopup({ ...invocation, holdOnExit: true }) === null) {
      console.error("[worktree] ポップアップが開いているので削除できません");
      refocus();
    }
  };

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
    const result = handle.submit(current.id, values);
    if (!result.ok) {
      console.error(`[commandTemplates] ${current.id}: ${result.error}`);
      return;
    }
    closeTemplate();
    if (action === "copy") {
      void Clipboard.writeText(result.text);
      return;
    }
    if (current.tabId === null) return;
    app.manager.handlePaste(current.tabId, result.text);
    if (action === "run") app.manager.handleInput(current.tabId, "\r");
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
        // ワークツリーを消すのは作業を終えたときなので、ブランチも一緒に片付けるのを初期値にする
        removeWorktree.set({
          worktreePath: request.worktreePath,
          deleteBranch: true,
          force: false,
        });
        return;
      case "showConfig":
        if (options.config) configOpen.set(true);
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
            class="m-auto w-96 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel={current().title}
            onOpenChange={(e) => {
              if (!e.open) closePicker();
            }}
          >
            <Text class="px-3 pt-3 text-sm text-popover-foreground">{current().title}</Text>
            <Command
              autoFocus
              placeholder="絞り込む..."
              accessibilityLabel="候補"
              items={current().items}
              searchBarClass="border-b border-border px-3 py-2"
              searchClass="text-sm text-popover-foreground"
              listClass="max-h-72 p-1"
              itemClass="rounded-sm px-2 py-1.5 text-sm text-popover-foreground focus:bg-accent checked:text-primary"
              onSelect={(e) => {
                const onPick = current().onPick;
                closePicker();
                onPick(e.id);
              }}
              onCancel={() => closePicker()}
            />
          </Dialog>
        )}
      </If>
      <If when={removeWorktree()}>
        {(current) => (
          <Dialog
            animation="none"
            class="m-auto w-96 gap-3 rounded-lg border border-border bg-popover p-4 shadow-lg"
            backdropClass="bg-background/40"
            accessibilityLabel="ワークツリーの削除"
            onOpenChange={(e) => {
              if (!e.open) closeRemoveWorktree(false);
            }}
          >
            <Text class="text-sm text-popover-foreground">
              {`ワークツリー「${basename(current().worktreePath)}」を削除しますか？`}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {`${current().worktreePath} をポップアップのniwa worktree removeで削除し、このワークツリーのBoardも閉じます。`}
            </Text>
            <Box class="gap-2">
              <RemoveOption
                testID="remove-worktree-delete-branch"
                label="ブランチも削除する"
                checked={current().deleteBranch}
                onChange={(checked) => removeWorktree.set({ ...current(), deleteBranch: checked })}
              />
              <RemoveOption
                testID="remove-worktree-force"
                label="強制的に削除する"
                checked={current().force}
                onChange={(checked) => removeWorktree.set({ ...current(), force: checked })}
              />
              <Text class="pl-6 text-xs text-muted-foreground">
                未コミットの変更・未pushのコミット・ロックがあっても削除します
              </Text>
            </Box>
            <Box class="flex-row justify-end gap-2">
              <Box
                class="h-8 justify-center rounded-md border border-input px-3 hover:bg-accent"
                accessibilityLabel="キャンセル"
                onPress={() => closeRemoveWorktree(false)}
              >
                <Text class="text-sm text-popover-foreground">キャンセル</Text>
              </Box>
              <Box
                testID="remove-worktree-ok"
                class="h-8 justify-center rounded-md border border-destructive px-3 hover:bg-destructive/10"
                accessibilityLabel="削除"
                onPress={() => closeRemoveWorktree(true)}
              >
                <Text class="text-sm text-destructive">削除</Text>
              </Box>
            </Box>
          </Dialog>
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
            <Text class="text-sm text-popover-foreground">{current().title}</Text>
            <Text class="text-xs text-muted-foreground">{current().description}</Text>
            <Input
              ref={(ref) => promptInput.set(ref)}
              testID={current().testID}
              class="h-8 rounded-md border border-input px-2 text-sm text-foreground"
              defaultValue={current().value}
              autoFocus
              selectTextOnFocus
              onChange={(e) => prompt.set({ ...current(), value: e.value })}
              onSubmit={() => closePrompt(true)}
            />
          </Dialog>
        )}
      </If>
    </>
  );

  return { open, View };
}
