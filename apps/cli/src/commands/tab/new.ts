import { define } from "gunshi";
import { failAndExit } from "../../cli-error";
import { resolveIpcEndpoint, newTab, setTabAutoZoom } from "../../ipc-client";
import { createTargetResolver } from "../../resolve-target";

export default define({
  name: "new",
  description: "指定したタイルに新規タブを作成する",
  args: {
    tile: {
      type: "string",
      description:
        "対象のtileId（niwaterm listで確認）。省略時はこのコマンドを実行したタブのタイル（niwatermの外から実行した場合はフォーカス中のタイル）",
    },
    url: {
      type: "string",
      short: "u",
      description:
        "指定すると、そのURLを開くブラウザタブを作成する（省略時は通常のターミナルタブ）",
    },
    "custom-view": {
      type: "boolean",
      short: "c",
      description:
        "指定すると、niwaterm.config.tsのcustomViews設定を開くブラウザタブを作成する（--urlとは同時指定不可）",
    },
    view: {
      type: "string",
      description:
        "--custom-viewで開くビューのid（idはniwaterm config showで確認）。省略時は設定の先頭のビュー",
    },
    shell: {
      type: "string",
      short: "s",
      description:
        "指定したシェルプロファイル（idはniwaterm shell-profile listで確認）でターミナルタブを作成する（--url・--custom-viewとは同時指定不可）",
    },
    cwd: {
      type: "string",
      description:
        "作成するターミナルタブの作業ディレクトリ（省略時は対象タイルのアクティブタブが実際にいるディレクトリ。シェル統合が未導入等で不明な場合はOS標準。--shellと併用可、--url・--custom-viewとは同時指定不可）",
    },
    name: {
      type: "string",
      description:
        "作成するタブに付ける名前（省略時は連番のラベル。ターミナルタブ・ブラウザタブどちらにも付けられる）",
    },
    "auto-zoom": {
      type: "boolean",
      description:
        "指定すると、フォーカスしている間だけタイルをズームするタブとして作成する（niwaterm tab auto-zoom setと同じ）",
    },
  },
  run: async (ctx) => {
    const exclusiveFlags = [
      ctx.values.url !== undefined,
      ctx.values["custom-view"] === true,
      ctx.values.shell !== undefined,
    ].filter(Boolean).length;
    if (exclusiveFlags > 1) {
      failAndExit("tab newに失敗しました: --url・--custom-view・--shellは同時に指定できません");
    }
    if (
      ctx.values.cwd !== undefined &&
      (ctx.values.url !== undefined || ctx.values["custom-view"])
    ) {
      failAndExit("tab newに失敗しました: --cwdは--url・--custom-viewと同時に指定できません");
    }
    if (ctx.values.name !== undefined && ctx.values.name.trim() === "") {
      failAndExit("tab newに失敗しました: --nameに空の名前は指定できません");
    }
    if (ctx.values.view !== undefined && !ctx.values["custom-view"]) {
      failAndExit("tab newに失敗しました: --viewは--custom-viewと一緒に指定してください");
    }
    const endpoint = resolveIpcEndpoint();
    const target = createTargetResolver(endpoint, "tab new", { tileId: ctx.values.tile });
    const result = await newTab(
      endpoint,
      await target.tileId(),
      ctx.values.url,
      ctx.values["custom-view"],
      ctx.values.shell,
      ctx.values.cwd,
      ctx.values.view,
      ctx.values.name,
    );
    if (!result.ok) {
      failAndExit(`tab newに失敗しました: ${result.error}`);
    }
    if (ctx.values["auto-zoom"]) {
      const autoZoom = await setTabAutoZoom(endpoint, result.tabId, true);
      if (!autoZoom.ok) {
        failAndExit(
          `tab newに失敗しました: タブは作成したが自動ズームを設定できませんでした: ${autoZoom.error}`,
        );
      }
    }
    console.log(`tab: ${result.tabId}`);
  },
});
