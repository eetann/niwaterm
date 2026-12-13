import { View } from "nsh";
import type { ResizeEdge } from "nsh/desktop";

const EDGE = 4;
const CORNER = 8;

function Handle(props: { edge: ResizeEdge; style: Record<string, number> }) {
  return (
    <View
      testID={`window-resize-${props.edge}`}
      class="absolute"
      style={props.style}
      desktop={{ windowResize: props.edge }}
    />
  );
}

/**
 * 枠なしウィンドウの縁へ置く、掴むとウィンドウの大きさを変えられる透明な取っ手。
 * OSの枠を外すとリサイズの当たり判定も無くなるため、中身より手前へ重ねて置く
 */
export function WindowResizeEdges() {
  return (
    <>
      <Handle edge="top" style={{ top: 0, left: CORNER, right: CORNER, height: EDGE }} />
      <Handle edge="bottom" style={{ bottom: 0, left: CORNER, right: CORNER, height: EDGE }} />
      <Handle edge="left" style={{ left: 0, top: CORNER, bottom: CORNER, width: EDGE }} />
      <Handle edge="right" style={{ right: 0, top: CORNER, bottom: CORNER, width: EDGE }} />
      <Handle edge="topLeft" style={{ top: 0, left: 0, width: CORNER, height: CORNER }} />
      <Handle edge="topRight" style={{ top: 0, right: 0, width: CORNER, height: CORNER }} />
      <Handle edge="bottomLeft" style={{ bottom: 0, left: 0, width: CORNER, height: CORNER }} />
      <Handle edge="bottomRight" style={{ bottom: 0, right: 0, width: CORNER, height: CORNER }} />
    </>
  );
}
