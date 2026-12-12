//! スクロールバックを含む画面の文字列検索（コピーモードの検索・ハイライト用）。

use super::ffi;

/// 検索の一致。位置は履歴座標の（桁, 行）で、両端を含む
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SearchMatch {
    pub start: (u16, u64),
    pub end: (u16, u64),
}

/// どこまで探すか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchScope {
    /// スクロールバックを含む全体を最後まで探す
    All,
    /// ビューポートに掛かる一致。描画のたびに呼ぶハイライト用で、探す量が少ない。
    /// ページ単位で集めるため、画面のすぐ外の一致も混ざる
    Viewport,
}

/// libghostty-vtの検索。端末1つにつき1つを使い回し、検索文字列だけ差し替える。
/// 解放は端末に触るため、端末より先に捨てる
pub(super) struct Searcher {
    api: &'static ffi::Api,
    raw: ffi::Search,
    needle: String,
}

impl Searcher {
    pub(super) fn new(api: &'static ffi::Api, term: ffi::Terminal) -> Result<Self, String> {
        let mut raw: ffi::Search = std::ptr::null_mut();
        let rc = unsafe { (api.ghostty_search_new)(std::ptr::null(), &mut raw, term) };
        if rc != ffi::SUCCESS {
            return Err(format!("ghostty_search_new failed: {rc}"));
        }
        Ok(Self {
            api,
            raw,
            needle: String::new(),
        })
    }

    /// 一致を探し、選択範囲（grid ref）のまま返す。grid refは次に端末へ触るまでしか使えない
    pub(super) fn matches(&mut self, needle: &str, scope: SearchScope) -> Vec<ffi::Selection> {
        let api = self.api;
        if needle != self.needle {
            let value = ffi::GString {
                ptr: needle.as_ptr(),
                len: needle.len(),
            };
            let rc = unsafe {
                (api.ghostty_search_set)(
                    self.raw,
                    ffi::SEARCH_OPT_NEEDLE,
                    (&raw const value).cast(),
                )
            };
            if rc != ffi::SUCCESS {
                return Vec::new();
            }
            self.needle = needle.to_owned();
        }
        let (rc, data) = match scope {
            SearchScope::All => (
                unsafe { (api.ghostty_search_run)(self.raw) },
                ffi::SEARCH_DATA_MATCHES,
            ),
            SearchScope::Viewport => (
                unsafe { (api.ghostty_search_feed)(self.raw) },
                ffi::SEARCH_DATA_VIEWPORT_MATCHES,
            ),
        };
        if rc != ffi::SUCCESS {
            return Vec::new();
        }
        let mut probe = ffi::SelectionBuffer {
            ptr: std::ptr::null_mut(),
            cap: 0,
            len: 0,
        };
        let rc = unsafe { (api.ghostty_search_get)(self.raw, data, (&raw mut probe).cast()) };
        if rc != ffi::OUT_OF_SPACE {
            return Vec::new();
        }
        let mut out: Vec<ffi::Selection> = (0..probe.len)
            .map(|_| ffi::Selection {
                size: size_of::<ffi::Selection>(),
                start: ffi::GridRef::empty(),
                end: ffi::GridRef::empty(),
                rectangle: false,
            })
            .collect();
        let mut buf = ffi::SelectionBuffer {
            ptr: out.as_mut_ptr(),
            cap: out.len(),
            len: 0,
        };
        let rc = unsafe { (api.ghostty_search_get)(self.raw, data, (&raw mut buf).cast()) };
        if rc != ffi::SUCCESS {
            return Vec::new();
        }
        out.truncate(buf.len);
        out
    }
}

impl Drop for Searcher {
    fn drop(&mut self) {
        unsafe { (self.api.ghostty_search_free)(self.raw) };
    }
}
