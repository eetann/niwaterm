// キーバインド・CLI・マウスで切り替えた表示状態（ステータスバー・サイドバーを隠したか、サイドバーの幅・折りたたみ）。
// 設定の値ではないので、状態ディレクトリの1つのファイルへ項目ごとに書き足して残す。

import { AppInfo } from "niwaterm-native";

const UI_STATE_FILE = "ui-state.json";
const VERSION = 1;

export interface UiState {
  statusBarHidden?: boolean;
  sidebarHidden?: boolean;
  sidebarWidth?: number;
  /** サイドバーで折りたたんだワークスペースのid */
  collapsedWorkspaces?: string[];
}

export function loadUiState(): UiState {
  try {
    const text = AppInfo.readStateFile(UI_STATE_FILE);
    if (text === null) return {};
    const data = JSON.parse(text) as Record<string, unknown>;
    if (data["version"] !== VERSION) return {};
    const state: UiState = {};
    if (typeof data["statusBarHidden"] === "boolean")
      state.statusBarHidden = data["statusBarHidden"];
    if (typeof data["sidebarHidden"] === "boolean") state.sidebarHidden = data["sidebarHidden"];
    if (typeof data["sidebarWidth"] === "number" && Number.isFinite(data["sidebarWidth"])) {
      state.sidebarWidth = data["sidebarWidth"];
    }
    const collapsed = data["collapsedWorkspaces"];
    if (Array.isArray(collapsed) && collapsed.every((id) => typeof id === "string")) {
      state.collapsedWorkspaces = collapsed;
    }
    return state;
  } catch {
    return {};
  }
}

/** 渡した項目だけを書き換える。ほかの項目は前の値のまま残す */
export function saveUiState(patch: UiState): void {
  try {
    const next = { version: VERSION, ...loadUiState(), ...patch };
    AppInfo.writeStateFile(UI_STATE_FILE, `${JSON.stringify(next, null, 2)}\n`);
  } catch (err) {
    console.error(`[ui-state] 表示状態を保存できませんでした: ${String(err)}`);
  }
}
