/**
 * 入力欄の選択色。付けないとOSの選択色のままで、Windowsは地の明暗に関わらず明るい水色、
 * macOSはOSの明暗の色になり、テーマの地や文字色と食い違うと選択中の文字が読めなくなる。
 * テーマの`primary`を薄く敷けば、文字色を変えずに明暗どちらの地でも読める
 */
export const INPUT_SELECTION = "selection:bg-primary/30";
