//! 設定のfont-familyの並びから、canvasへ渡すフォント名を決める。
//!
//! nsh 0.9.0のWindowsのcanvasは、`font`のfamilyを並びのまま1つの名前としてDirectWriteへ渡す。
//! 並び（`"HackGen Console NF", Menlo, monospace`）は見つからずに既定のUIフォント（プロポーショナル）で
//! 描かれる一方、`measure_text`は並びを解いて測るので、セルの幅と描いた文字がずれる。
//! そこでWindowsでは、インストール済みの最初の1つを選んで1つの名前で渡す。macOSのcanvasは並びを解けるのでそのまま渡す
//!
//! 詳細: docs/known-issues/nsh-windows-canvas-ignores-font-family-list.md

/// `family`（CSSのfont-familyの並び）のうち、canvasへ渡すもの。Windowsで1つも見つからなければ`fallback`
pub(super) fn canvas_family(family: &str, fallback: &str) -> String {
    if !cfg!(windows) {
        return family.to_owned();
    }
    let mut names = Vec::new();
    nsh_core::for_each_font_family(family, |f| {
        names.push(match f {
            nsh_core::FamilyName::Named(name) => name.to_owned(),
            nsh_core::FamilyName::Monospace => "Cascadia Mono".to_owned(),
            _ => String::new(),
        });
    });
    first_installed(&names, installed).map_or_else(|| fallback.to_owned(), |n| format!("'{n}'"))
}

/// `names`のうち`exists`が見つけた最初のもの。無ければApple向けの名前（Menlo等）をWindowsにある等幅へ読み替えて探す
fn first_installed(names: &[String], exists: impl Fn(&str) -> bool) -> Option<&str> {
    names
        .iter()
        .map(String::as_str)
        .filter(|n| !n.is_empty())
        .find(|n| exists(n))
        .or_else(|| {
            names
                .iter()
                .filter_map(|n| apple_alias(n))
                .find(|n| exists(n))
        })
}

fn apple_alias(name: &str) -> Option<&'static str> {
    matches!(name, "Menlo" | "Monaco" | "SF Mono" | "Courier").then_some("Consolas")
}

#[cfg(windows)]
fn installed(name: &str) -> bool {
    use windows::{
        Win32::Graphics::DirectWrite::{
            DWRITE_FACTORY_TYPE_SHARED, DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection,
        },
        core::{BOOL, HSTRING},
    };
    // SAFETY: COMの呼び出しで、出力先はすべてローカル変数
    unsafe {
        let Ok(factory) = DWriteCreateFactory::<IDWriteFactory>(DWRITE_FACTORY_TYPE_SHARED) else {
            return false;
        };
        let mut collection: Option<IDWriteFontCollection> = None;
        if factory
            .GetSystemFontCollection(&mut collection, false)
            .is_err()
        {
            return false;
        }
        let Some(collection) = collection else {
            return false;
        };
        let (mut index, mut exists) = (0u32, BOOL(0));
        collection
            .FindFamilyName(&HSTRING::from(name), &mut index, &mut exists)
            .is_ok()
            && exists.as_bool()
    }
}

#[cfg(not(windows))]
fn installed(_: &str) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_first_installed_family() {
        let list: Vec<String> = ["HackGen Console NF", "SF Mono", "Cascadia Mono"]
            .map(str::to_owned)
            .into();
        assert_eq!(
            first_installed(&list, |n| n == "Cascadia Mono"),
            Some("Cascadia Mono")
        );
        assert_eq!(
            first_installed(&list, |n| n == "Consolas"),
            Some("Consolas")
        );
        assert_eq!(first_installed(&list, |_| false), None);
    }

    #[cfg(windows)]
    #[test]
    fn passes_one_installed_family_to_the_canvas() {
        assert_eq!(
            canvas_family("\"No Such Font 123\", Consolas, monospace", "x"),
            "'Consolas'"
        );
        assert_eq!(canvas_family("\"No Such Font 123\"", "x"), "x");
    }
}
