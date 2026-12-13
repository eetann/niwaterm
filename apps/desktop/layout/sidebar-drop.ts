// サイドバーのドラッグで並び替えるときの落とし先。nshでは要素の位置を後から測れないので、各行が
// onLayoutで知らせた位置を覚えておき、離した高さから落とし先を決める。

/** 行の縦の範囲。ワークスペースの区画は一覧の上端から、Boardの行は所属する区画のBoardの並びの上端から測る */
export interface RowSpan {
  top: number;
  height: number;
}

const middle = (span: RowSpan) => span.top + span.height / 2;

/**
 * 並んだものから1つを動かしたとき、中心を`y`へ落とすと何番目（動かすものを抜いた並びでの位置）に
 * なるか。`spans`は並び順で、位置の分からないものは数えない
 */
export function indexAt(
  spans: readonly (RowSpan | undefined)[],
  movingIndex: number,
  y: number,
): number {
  let index = 0;
  spans.forEach((span, i) => {
    if (i !== movingIndex && span && middle(span) < y) index += 1;
  });
  return index;
}

export interface SidebarDropWorkspace {
  workspaceId: string;
  boardIds: readonly string[];
}

/** サイドバー1つ分の、行の位置の控えと落とし先の計算 */
export function createSidebarDrop() {
  const workspaceSpans = new Map<string, RowSpan>();
  const boardSpans = new Map<string, RowSpan>();
  // 区画の上端から、その中のBoardの並びの上端まで（見出しの高さ）
  const boardListTops = new Map<string, number>();

  /** ワークスペースを`translation`だけ動かして離したときの移動先の番号 */
  function workspaceIndex(
    workspaceIds: readonly string[],
    movingId: string,
    translation: number,
  ): number | null {
    const span = workspaceSpans.get(movingId);
    if (!span) return null;
    return indexAt(
      workspaceIds.map((id) => workspaceSpans.get(id)),
      workspaceIds.indexOf(movingId),
      middle(span) + translation,
    );
  }

  /** Boardを`translation`だけ動かして離したときの、移動先のワークスペースとその中での番号 */
  function boardTarget(
    workspaces: readonly SidebarDropWorkspace[],
    fromWorkspaceId: string,
    boardId: string,
    translation: number,
  ): { workspaceId: string; index: number } | null {
    const section = workspaceSpans.get(fromWorkspaceId);
    const row = boardSpans.get(boardId);
    if (!section || !row) return null;
    const y = section.top + (boardListTops.get(fromWorkspaceId) ?? 0) + middle(row) + translation;
    // 区画の中に落ちたらその区画、外なら一番近い区画
    let target: (SidebarDropWorkspace & { top: number }) | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const w of workspaces) {
      const span = workspaceSpans.get(w.workspaceId);
      if (!span) continue;
      const bottom = span.top + span.height;
      const distance = y < span.top ? span.top - y : y > bottom ? y - bottom : 0;
      if (distance < best) {
        best = distance;
        target = { ...w, top: span.top };
      }
    }
    if (!target) return null;
    const top = target.top + (boardListTops.get(target.workspaceId) ?? 0);
    const spans = target.boardIds.map((id) => {
      const span = boardSpans.get(id);
      return span ? { top: top + span.top, height: span.height } : undefined;
    });
    return {
      workspaceId: target.workspaceId,
      index: indexAt(spans, target.boardIds.indexOf(boardId), y),
    };
  }

  return {
    setWorkspaceSpan: (id: string, span: RowSpan) => void workspaceSpans.set(id, span),
    setBoardSpan: (id: string, span: RowSpan) => void boardSpans.set(id, span),
    setBoardListTop: (workspaceId: string, top: number) => void boardListTops.set(workspaceId, top),
    workspaceIndex,
    boardTarget,
  };
}

export type SidebarDrop = ReturnType<typeof createSidebarDrop>;
