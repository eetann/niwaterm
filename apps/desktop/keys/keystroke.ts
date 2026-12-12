// 設定のキー表記（@niwaterm/configのParsedKeyBinding・ParsedSecondKey）を、nshの`keymap.bind`が
// 受け取るキーストローク（"ctrl+b"・"shift+d"）へ変える。nshはキーをUS配列でShiftを押さない文字で
// 名付けるため、Shiftで打つ記号（"%"・":"）はShiftと元のキーへ分ける。

/** US配列でShiftを押して打つ記号と、そのキーのShift無しの文字 */
const SHIFTED_SYMBOLS: Record<string, string> = {
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
  "~": "`",
};

/** 設定のキー名のうち、nshが別の名前で呼ぶもの */
const KEY_NAMES: Record<string, string> = {
  "=": "plus",
  "-": "minus",
  " ": "space",
  esc: "escape",
  return: "enter",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
};

export interface KeyParts {
  cmd?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift: boolean;
  key: string;
}

/** nshのキーストローク。修飾子はnshの表記の順（cmd・ctrl・alt・shift）に並べる */
export function toKeystroke(parts: KeyParts): string {
  let key = parts.key.toLowerCase();
  let shift = parts.shift;
  const base = SHIFTED_SYMBOLS[key];
  if (base !== undefined) {
    key = base;
    shift = true;
  }
  key = KEY_NAMES[key] ?? key;
  const modifiers = [
    parts.cmd ? "cmd" : null,
    parts.ctrl ? "ctrl" : null,
    parts.alt ? "alt" : null,
    shift ? "shift" : null,
  ].filter((m) => m !== null);
  return [...modifiers, key].join("+");
}
