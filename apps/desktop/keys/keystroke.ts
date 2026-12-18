// 設定のキー表記（@niwaterm/configのParsedKeyBinding・ParsedSecondKey）を、nshの`keymap.bind`が
// 受け取るキーストローク（"ctrl+b"・"shift+d"）へ変える。nshはキーをUS配列でShiftを押さない文字で
// 名付けるため、記号は実際の配列でそれを打つキー（引けなければUS配列でのキー）へ直す。
// JIS配列の`:`はUS配列の`;`のキーにあるので、US配列のつもりで`shift+;`へ割り当てると効かない。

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

/**
 * 記号を今のキーボード配列で打つキー（`";"`・`"shift+;"`、nshの名前）。引けなければnull。
 * 起動時にアプリが配列を引く関数を入れる。入れるまで・テストではUS配列として扱う
 */
let layoutKeystroke: (symbol: string) => string | null = () => null;

export function setLayoutKeystroke(resolve: (symbol: string) => string | null): void {
  layoutKeystroke = resolve;
}

/** 英数字・名前のあるキー（"up"・"space"）以外の、1文字の記号か */
export function isSymbol(key: string): boolean {
  return key.length === 1 && !/[a-z0-9 ]/.test(key);
}

/** nshのキーストローク。修飾子はnshの表記の順（cmd・ctrl・alt・shift）に並べる */
export function toKeystroke(parts: KeyParts): string {
  let key = parts.key.toLowerCase();
  let shift = parts.shift;
  const fromLayout = isSymbol(key) ? layoutKeystroke(key) : null;
  const base = SHIFTED_SYMBOLS[key];
  if (fromLayout !== null) {
    shift ||= fromLayout.startsWith("shift+");
    key = fromLayout.replace(/^shift\+/, "");
  } else if (base !== undefined) {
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
