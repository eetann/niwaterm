/** 角丸でなくても確保する、タイルの枠と中身の間の余白(px) */
const MIN_TILE_INSET_PX = 2;

/**
 * 角の丸みがradius(px)・枠の太さがborderWidth(px)のタイルで、中身（タブバー・ターミナル・
 * ブラウザのwebview）を枠の外周からどれだけ離せば角が枠に食い込まないかを返す。
 *
 * ブラウザタブのwebviewはネイティブのオーバーレイでborder-radiusのクリップが効かず、
 * 四角いまま枠の上に描かれる。そのため中身の矩形の角が、枠の内側の弧
 * （中心(r, r)・半径r-borderWidth）に収まるまで内側へ寄せる。
 * 角の点(p, p)と弧の中心の距離√2(r-p)がr-borderWidth以下になる最小のpを整数pxへ切り上げる
 * （小数pxの余白はセル幅の計測をにじませるため）
 */
export function tileContentInset(radius: number, borderWidth = 1): number {
  const needed = Math.ceil(radius - Math.max(0, radius - borderWidth) / Math.SQRT2);
  return Math.max(MIN_TILE_INSET_PX, needed);
}

/** 枠の太さと、枠の内側に取る余白(px) */
export interface TileFrameInsets {
  borderWidth: number;
  padding: number;
}

/**
 * フォーカス中だけ枠をfocusedBorderWidthへ太くする面の、枠の太さと余白を返す。
 * 枠と余白の合計はフォーカスの有無で変えず、太い枠の内側にinnerPaddingを残す。
 * 合計が変わるとフォーカスが移るたびに中身の位置と大きさがずれる（タイルなら端末のcols/rowsが
 * 振り直され、TUIが再描画される）ため
 */
export function focusFrameInsets(
  focusedBorderWidth: number,
  focused: boolean,
  innerPadding: number,
): TileFrameInsets {
  const thickest = Math.max(1, focusedBorderWidth);
  const borderWidth = focused ? thickest : 1;
  return { borderWidth, padding: thickest + innerPadding - borderWidth };
}

/** タイルの枠の太さと余白。中身の角が太い枠の内側の弧へ食い込まない余白を取る */
export function tileFrameInsets(
  radius: number,
  focusedBorderWidth: number,
  focused: boolean,
): TileFrameInsets {
  const inner = tileContentInset(radius, Math.max(1, focusedBorderWidth));
  return focusFrameInsets(focusedBorderWidth, focused, inner);
}
