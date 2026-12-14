// 端末に重ねる状態の表示。右上にはCOPY MODE・SCROLLBACK・COPIEDのバッジを縦に積み、
// コピーモードの検索プロンプトと知らせはvimのコマンドラインと同じく左下に出す。

import { Text, View } from "nsh";
import { copiedNotice, copiedVisible } from "../terminal/clipboard";
import { copyModeStatuses } from "../terminal/session";

const COPY_MODE_LABEL = "COPY MODE · hjkl/w/b 移動 · /? n/N 検索 · v/V 選択 · y コピー · q 終了";
const SCROLLBACK_LABEL = "SCROLLBACK · キー入力で最新行へ戻る";

const BADGE_CLASS = "rounded-xs px-2 py-0.5";
const BADGE_TEXT_CLASS = "text-2xs text-primary-foreground";
const STATUS_TEXT_CLASS = "font-mono text-xs text-primary-foreground";

/** セッション`sessionId`がコピーモード中か */
export function inCopyMode(sessionId: number): boolean {
  return copyModeStatuses()[sessionId] !== undefined;
}

/** セッション`sessionId`がコピーモードの検索文字列を入力中か */
export function inCopyModeSearch(sessionId: number): boolean {
  return copyModeStatuses()[sessionId]?.searchPrompt != null;
}

export interface TerminalBadgesProps {
  sessionId: () => number;
  /** スクロールバックを遡っている */
  scrolled: () => boolean;
  /** コピー完了バッジをこの端末に出すか（フォーカス中のウィンドウの、操作中の端末だけ） */
  showCopied: () => boolean;
  /** IMEで変換中の文字。検索文字列の入力中はプロンプトの末尾へ下線付きで足す */
  composition: () => string;
}

export function TerminalBadges(props: TerminalBadgesProps) {
  const copyMode = () => inCopyMode(props.sessionId());
  const status = () => copyModeStatuses()[props.sessionId()];
  const copied = () => (props.showCopied() ? copiedNotice() : null);
  return (
    <>
      <View class="absolute top-1.5 right-2.5 items-end gap-1" style={{ pointerEvents: "none" }}>
        <If when={copyMode()}>
          {() => (
            <View
              testID="copy-mode-badge"
              class={`${BADGE_CLASS} bg-primary`}
              style={{ opacity: 0.9 }}
            >
              <Text class={BADGE_TEXT_CLASS}>{COPY_MODE_LABEL}</Text>
            </View>
          )}
        </If>
        {/* コピーモードは遡った位置で操作するのが普通なので、その間はSCROLLBACKを重ねない */}
        <If when={!copyMode() && props.scrolled()}>
          {() => (
            <View
              testID="scrollback-badge"
              class={`${BADGE_CLASS} bg-warning`}
              style={{ opacity: 0.9 }}
            >
              <Text class={BADGE_TEXT_CLASS}>{SCROLLBACK_LABEL}</Text>
            </View>
          )}
        </If>
        <If when={copied()}>
          {(notice) => (
            <View
              testID="copied-badge"
              class={`${BADGE_CLASS} bg-success`}
              style={{
                opacity: copiedVisible() ? 0.9 : 0,
                transitionProperty: "opacity",
                transitionDuration: 200,
              }}
            >
              <Text class={BADGE_TEXT_CLASS}>{notice().label}</Text>
            </View>
          )}
        </If>
      </View>
      <If when={status()?.searchPrompt ?? status()?.message}>
        {(line) => (
          <View
            testID="copy-mode-status"
            class={
              status()?.searchPrompt
                ? "absolute bottom-0 left-0 rounded-tr-xs bg-primary px-2 py-0.5"
                : "absolute bottom-0 left-0 rounded-tr-xs bg-destructive px-2 py-0.5"
            }
            style={{ pointerEvents: "none" }}
          >
            <View class="flex-row">
              <Text class={STATUS_TEXT_CLASS}>{line()}</Text>
              <If when={status()?.searchPrompt}>
                {() => (
                  <>
                    <Text testID="copy-mode-composition" class={`${STATUS_TEXT_CLASS} underline`}>
                      {props.composition()}
                    </Text>
                    <Text class={STATUS_TEXT_CLASS}>▏</Text>
                  </>
                )}
              </If>
            </View>
          </View>
        )}
      </If>
    </>
  );
}
