/**
 * ページ内のHTML5ドラッグ＆ドロップを、OSのドラッグを使わずにページの中だけで組み立てるスクリプト。
 *
 * nsh版（Windows）はWebView2をコンポジション方式で載せており、ページで始まったドラッグの
 * ドロップ先はnshがウィンドウへ登録したファイル用のIDropTargetになる。nshはそこからWebView2へ
 * ドラッグを中継しない（`ICoreWebView2CompositionController3`のDragEnter等を呼ばない）ため、
 * `dragover`・`drop`がページへ一度も届かず、カーソルは禁止マークのまま終わる。
 *
 * そこで、ページの`dragstart`の処理が終わった時点（windowのbubble phase）でOSのドラッグを
 * 取り消し、以降のマウス移動から`drag`・`dragenter`・`dragover`・`dragleave`・`drop`・`dragend`を
 * 合成してページへ流す。載せたデータは`dragstart`の間なら読めるので、その場で写し取る。
 * ページの外（他アプリ・ファイル）とのやり取りはできないが、元々届いていないので失うものは無い。
 * `dragstart`でstopPropagationするページは、windowまで届かないので対象外になる。
 */

/** マウスを動かさなくても`drag`・`dragover`を撃ち直す間隔。ブラウザは静止中も撃ち続ける */
const DRAGOVER_INTERVAL_MS = 100;

/**
 * ページにドラッグの代替を入れる。2回流しても二重には入れない
 * （関数をtoStringで渡すと、バンドラが内側の参照を改名したときに壊れるため文字列で書く）
 */
export function buildBrowserDragShimScript(): string {
  return `(() => {
    if (window.__niwatermDragShim) return;
    window.__niwatermDragShim = true;
    const DT = window.DataTransfer;
    const DE = window.DragEvent;
    if (!DT || !DE) return;

    // dragoverの前に入れておくdropEffect（HTML仕様のeffectAllowedからの対応表）
    const INITIAL_EFFECT = {
      none: "none", copy: "copy", copyLink: "copy", copyMove: "copy", all: "copy",
      link: "link", linkMove: "link", move: "move", uninitialized: "copy",
    };
    const CURSOR = { none: "no-drop", copy: "copy", link: "alias", move: "move" };

    let session = null;

    const fire = (s, target, type, at) => {
      const ev = new DE(type, {
        bubbles: true,
        cancelable: type !== "dragleave" && type !== "dragend",
        composed: true,
        dataTransfer: s.data,
        clientX: at.clientX, clientY: at.clientY,
        screenX: at.screenX, screenY: at.screenY,
        ctrlKey: at.ctrlKey, shiftKey: at.shiftKey, altKey: at.altKey, metaKey: at.metaKey,
        buttons: type === "dragend" || type === "drop" ? 0 : 1,
      });
      target.dispatchEvent(ev);
      return ev;
    };

    const pointOf = (e) => ({
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    });

    const targetAt = (at) =>
      document.elementFromPoint(at.clientX, at.clientY) || document.body || document.documentElement;

    const placeGhost = (s, at) => {
      if (!s.ghost) return;
      s.ghost.style.transform =
        "translate(" + (at.clientX - s.offsetX) + "px, " + (at.clientY - s.offsetY) + "px)";
    };

    // 掴んだ要素の写しをカーソルに付いて回らせる（本物のドラッグのドラッグイメージの代わり）
    const makeGhost = (s, at) => {
      if (!(s.source instanceof Element) || !document.body) return;
      const rect = s.source.getBoundingClientRect();
      const ghost = s.source.cloneNode(true);
      ghost.removeAttribute("id");
      Object.assign(ghost.style, {
        position: "fixed", left: "0px", top: "0px", margin: "0px",
        width: rect.width + "px", height: rect.height + "px", boxSizing: "border-box",
        opacity: "0.6", pointerEvents: "none", zIndex: "2147483647",
      });
      document.body.appendChild(ghost);
      s.ghost = ghost;
      s.offsetX = at.clientX - rect.left;
      s.offsetY = at.clientY - rect.top;
      placeGhost(s, at);
    };

    const end = (s, at, dropping) => {
      if (session !== s) return;
      session = null;
      clearInterval(s.timer);
      if (s.ghost) s.ghost.remove();
      if (s.cursorStyle) s.cursorStyle.remove();
      let result = "none";
      if (dropping && s.current && s.effect !== "none") {
        s.data.dropEffect = s.effect;
        if (fire(s, s.current, "drop", at).defaultPrevented) result = s.effect;
      } else if (s.current) {
        fire(s, s.current, "dragleave", at);
      }
      s.data.dropEffect = result;
      fire(s, s.source, "dragend", at);
    };

    // 1回分の移動。dragを掴んだ要素へ、dragenter/dragleaveを入れ替わった先へ、dragoverを今の先へ撃つ
    const step = (s, at) => {
      s.last = at;
      placeGhost(s, at);
      if (fire(s, s.source, "drag", at).defaultPrevented) {
        end(s, at, false);
        return;
      }
      if (session !== s) return;
      const el = targetAt(at);
      if (el !== s.current) {
        const previous = s.current;
        fire(s, el, "dragenter", at);
        s.current = el;
        if (previous) fire(s, previous, "dragleave", at);
      }
      if (session !== s) return;
      s.data.dropEffect = INITIAL_EFFECT[s.data.effectAllowed] || "copy";
      const over = fire(s, s.current, "dragover", at);
      s.effect = over.defaultPrevented ? s.data.dropEffect : "none";
      if (s.cursorStyle) {
        s.cursorStyle.textContent = "* { cursor: " + (CURSOR[s.effect] || "move") + " !important; }";
      }
    };

    // ページのdragstartの後（bubble phaseの最後）でOSのドラッグを取り消し、ページ内のドラッグを始める
    window.addEventListener("dragstart", (e) => {
      if (session || e.defaultPrevented || !e.dataTransfer) return;
      const native = e.dataTransfer;
      const data = new DT();
      for (const type of Array.from(native.types)) {
        if (type === "Files") continue;
        try { data.setData(type, native.getData(type)); } catch (err) {}
      }
      // コンストラクタで作ったDataTransferはドラッグ用ではないため、Chromiumは
      // dropEffect・effectAllowedへの代入を黙って捨てる。インスタンスに値を持たせて上書きする
      const effects = { drop: "none", allowed: native.effectAllowed || "uninitialized" };
      Object.defineProperty(data, "dropEffect", {
        configurable: true,
        get: () => effects.drop,
        set: (v) => { if (CURSOR[v]) effects.drop = v; },
      });
      Object.defineProperty(data, "effectAllowed", {
        configurable: true,
        get: () => effects.allowed,
        // dragstartの外では変えられない（HTML仕様）
        set: () => {},
      });
      e.preventDefault();
      const at = pointOf(e);
      const source = e.target && e.target.nodeType === 3 ? e.target.parentNode : e.target;
      const s = {
        source, data, current: null, effect: "none", last: at,
        timer: 0, ghost: null, cursorStyle: null, offsetX: 0, offsetY: 0,
      };
      session = s;
      makeGhost(s, at);
      if (document.head) {
        s.cursorStyle = document.createElement("style");
        document.head.appendChild(s.cursorStyle);
      }
      s.timer = setInterval(() => {
        if (session === s) step(s, s.last);
      }, ${DRAGOVER_INTERVAL_MS});
    });

    // ドラッグ中のマウスはページへ渡さない（本物のドラッグ中もページはmousemoveを受け取らない）
    const swallow = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("mousemove", (e) => {
      const s = session;
      if (!s) return;
      swallow(e);
      // ボタンが離れているのにmouseupが来ていない（ウィンドウの外で離した等）なら取り消す
      if ((e.buttons & 1) === 0) {
        end(s, pointOf(e), false);
        return;
      }
      step(s, pointOf(e));
    }, true);
    window.addEventListener("mouseup", (e) => {
      const s = session;
      if (!s) return;
      swallow(e);
      const at = pointOf(e);
      step(s, at);
      end(s, at, true);
    }, true);
    window.addEventListener("keydown", (e) => {
      const s = session;
      if (!s || e.key !== "Escape") return;
      swallow(e);
      end(s, s.last, false);
    }, true);
    window.addEventListener("blur", () => {
      if (session) end(session, session.last, false);
    });
  })();`;
}
