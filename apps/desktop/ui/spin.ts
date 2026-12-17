import { lifecycle } from "nsh";

/**
 * スピナーを今回すか（リアクティブ）。アプリが前面でフォーカスを持つ間だけ回す。
 * 回転は毎フレーム描き直すので、見ていない間も回すと電力を使い続けるため
 */
export function spinning(): boolean {
  return lifecycle() === "active";
}

/** 回り続けるスピナーに付けるクラス（リアクティブ）。止める間は空 */
export function spinClass(): string {
  return spinning() ? "animate-spin" : "";
}
