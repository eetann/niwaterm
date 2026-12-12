import type { KeybindAction, KeybindingsConfig } from "@niwaterm/config";

function formatKeyToken(token: string): string {
  return token
    .split("+")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("+");
}

/**
 * ツールチップに添える、アクションを呼ぶprefixキーと2打目（`Ctrl+B C`）。prefixが無い、または
 * そのアクションへ割り当てたキーが無ければundefined
 */
export function shortcutLabelForAction(
  config: KeybindingsConfig,
  action: KeybindAction,
): string | undefined {
  const prefix = config.prefix;
  if (!prefix) return undefined;
  const entry = Object.entries(config.bindings ?? {}).find(
    ([, boundAction]) => boundAction === action,
  );
  if (!entry) return undefined;
  return `${formatKeyToken(prefix)} ${formatKeyToken(entry[0])}`;
}
