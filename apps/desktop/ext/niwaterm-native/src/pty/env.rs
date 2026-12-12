//! タブのシェルへ渡す起動コマンドと環境変数の組み立て。Electrobun版のsrc/bun/pty.ts
//! （shellCommand・buildEnv）とsrc/bun/macos-locale.tsに同じ規則があり、移行が終わるまでは両方を揃える

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};

/// 起動するシェルのコマンドライン。shellは空白区切りで単純に分割する（クォート・エスケープ非対応）。
/// WSLのディストロ起動（`wsl.exe -d Ubuntu`）やシェルプロファイルの引数を書けるようにするため
pub fn shell_command(shell: Option<&str>, windows: bool) -> Vec<String> {
    let parts: Vec<String> = shell
        .unwrap_or("")
        .split(' ')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    if !parts.is_empty() {
        return parts;
    }
    // Windowsにはログインシェルの概念が無いため、プロファイル読み込みは各シェルの既定に任せる
    if windows {
        vec!["powershell.exe".into(), "-NoLogo".into()]
    } else {
        vec!["/bin/zsh".into(), "-il".into()]
    }
}

/// アプリの環境変数には入っているが、タブのシェルへ引き継いではいけない変数。
///
/// - 起動元ターミナルの素性（TMUX等）。`$TMUX`の有無で描画先を切り替えるツール（fzfの`--tmux`）が
///   niwatermのタブをtmuxの中だと誤認し、画面が起動元のtmuxへ吸われる
/// - niwaterm自身の起動設定（NIWATERM_APP_NAME・設定/状態ディレクトリ）。
///   タブ内で起動した別インスタンスや`niwa init`が、起動中のインスタンス用の値を引き継いでしまう
/// - 起動元タブのNIWATERM_TAB_ID。タブIDを注入しない子シェルが、無関係な起動元のタブだと誤認する。
///   タブ・ポップアップは自分のIDを明示的に注入する
/// - 起動元のAIエージェントのセッション（CLAUDECODE等）。タブのシェルがエージェントの中だと誤認され、
///   `astro dev`が切り離されたバックグラウンドのサーバーとして起動するなどの挙動の違いが出る
const INHERITED_TERMINAL_ENV_KEYS: &[&str] = &[
    "TMUX",
    "TMUX_PANE",
    // TERM_PROGRAMはniwaterm自身の名前へ差し替えるため、版数だけが起動元のまま残らないようにする
    "TERM_PROGRAM_VERSION",
    // GNU screen
    "STY",
    "ZELLIJ",
    "ZELLIJ_PANE_ID",
    "ZELLIJ_SESSION_NAME",
    "NIWATERM_APP_NAME",
    "NIWATERM_CONFIG_DIR",
    "NIWATERM_STATE_DIR",
    "NIWATERM_TAB_ID",
    "CLAUDECODE",
    "AI_AGENT",
    "CODEX_THREAD_ID",
    "CODEX_SANDBOX",
    "CODEX_SANDBOX_NETWORK_DISABLED",
];

/// 前方一致で引き継がない変数。Claude Codeはセッション固有の変数をこの接頭辞で版ごとに増やすため、
/// 名前を列挙すると追従しきれない
const INHERITED_TERMINAL_ENV_PREFIXES: &[&str] = &["CLAUDE_CODE_"];

const LOCALE_ENV_KEYS: &[&str] = &["LANG", "LC_ALL", "LC_CTYPE"];

/// [`build_env`]の入力のうち、実行環境から決まるもの
pub struct EnvContext<'a> {
    pub windows: bool,
    /// ロケール変数が1つも無いときに補う`LANG`。macOSだけ渡す（[`default_mac_lang`]）
    pub fallback_lang: Option<&'a str>,
}

/// タブのシェルへ渡す環境変数一式を作る。baseはアプリ自身の環境変数（`std::env::vars_os()`）。
/// argvはシェルの起動コマンドで、先頭が`wsl.exe`かどうかを見る
pub fn build_env(
    base: impl IntoIterator<Item = (OsString, OsString)>,
    argv: &[String],
    term: &str,
    extra: &[(String, String)],
    ctx: &EnvContext,
) -> Vec<(OsString, OsString)> {
    let mut env: BTreeMap<OsString, OsString> = base
        .into_iter()
        .filter(|(key, _)| !is_inherited_terminal_key(key))
        .collect();
    env.insert("TERM".into(), term.into());
    env.insert("TERM_PROGRAM".into(), "niwaterm".into());
    for (key, value) in extra {
        env.insert(key.into(), value.into());
    }
    if let Some(lang) = ctx.fallback_lang
        && !LOCALE_ENV_KEYS
            .iter()
            .any(|key| env.get(OsStr::new(key)).is_some_and(|v| !v.is_empty()))
    {
        // `LC_*`で上書きできるよう、`LC_ALL`ではなく`LANG`を補う
        env.insert("LANG".into(), lang.into());
    }
    // WSLは`WSLENV`に名前を並べた変数だけをLinux側へ渡す。注入した変数（NIWATERM_TAB_ID等）を
    // WSL内のシェルまで届けるため、WSLのタブだけWSLENVへ足す
    let is_wsl = argv
        .first()
        .is_some_and(|head| head.eq_ignore_ascii_case("wsl.exe"));
    if ctx.windows && is_wsl && !extra.is_empty() {
        let existing = env
            .get(OsStr::new("WSLENV"))
            .map(|v| v.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut names: Vec<&str> = existing.split(':').filter(|v| !v.is_empty()).collect();
        for (key, _) in extra {
            if !names.contains(&key.as_str()) {
                names.push(key);
            }
        }
        env.insert("WSLENV".into(), names.join(":").into());
    }
    env.into_iter().collect()
}

fn is_inherited_terminal_key(key: &OsStr) -> bool {
    let Some(key) = key.to_str() else {
        return false;
    };
    INHERITED_TERMINAL_ENV_KEYS.contains(&key)
        || INHERITED_TERMINAL_ENV_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix))
}

const FALLBACK_LANG: &str = "en_US.UTF-8";

/// macOSの言語・地域設定（`AppleLocale`、例: `ja_JP`・`en_JP`・`ja_JP@calendar=japanese`）から
/// `LANG`を決める。`en_JP`のように対応するPOSIXロケールが無い組み合わせがあるため、実在するもの
/// だけを採用する。文字化けを防ぐのが目的なので、エンコーディングは常にUTF-8にする
pub fn lang_from_apple_locale(
    apple_locale: Option<&str>,
    locale_exists: impl Fn(&str) -> bool,
) -> String {
    let base = apple_locale
        .map(|v| v.trim().split('@').next().unwrap_or(""))
        .unwrap_or("");
    if base.is_empty() {
        return FALLBACK_LANG.into();
    }
    let candidate = format!("{base}.UTF-8");
    if locale_exists(&candidate) {
        candidate
    } else {
        FALLBACK_LANG.into()
    }
}

/// macOSの言語・地域設定に合わせた`LANG`。Finder・Dockから起動したアプリはロケール変数を持たず、
/// そのままタブへ渡すと`ls`等が非ASCIIのファイル名を`?`に置き換える
/// （docs/known-issues/macos-app-has-no-locale-env.md）。初回だけ`defaults`を呼び、以降は使い回す
#[cfg(target_os = "macos")]
pub fn default_mac_lang() -> &'static str {
    use std::sync::OnceLock;
    static LANG: OnceLock<String> = OnceLock::new();
    LANG.get_or_init(|| {
        let apple_locale = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLocale"])
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).into_owned());
        lang_from_apple_locale(apple_locale.as_deref(), |name| {
            std::path::Path::new("/usr/share/locale")
                .join(name)
                .exists()
        })
    })
}

/// 実行中のプロセスの環境で[`EnvContext`]を作る
pub fn process_env_context() -> EnvContext<'static> {
    EnvContext {
        windows: cfg!(windows),
        #[cfg(target_os = "macos")]
        fallback_lang: Some(default_mac_lang()),
        #[cfg(not(target_os = "macos"))]
        fallback_lang: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(vars: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        vars.iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect()
    }

    fn get<'a>(env: &'a [(OsString, OsString)], key: &str) -> Option<&'a str> {
        env.iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| v.to_str())
    }

    const MAC: EnvContext = EnvContext {
        windows: false,
        fallback_lang: Some("ja_JP.UTF-8"),
    };
    const WIN: EnvContext = EnvContext {
        windows: true,
        fallback_lang: None,
    };

    fn argv(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn default_shell_depends_on_os() {
        assert_eq!(shell_command(None, true), ["powershell.exe", "-NoLogo"]);
        assert_eq!(shell_command(Some(""), false), ["/bin/zsh", "-il"]);
    }

    #[test]
    fn shell_is_split_on_spaces() {
        assert_eq!(
            shell_command(Some("wsl.exe  -d Ubuntu"), true),
            ["wsl.exe", "-d", "Ubuntu"]
        );
    }

    #[test]
    fn sets_term_and_drops_launcher_terminal_vars() {
        let env = build_env(
            base(&[
                ("PATH", "/bin"),
                ("TMUX", "/tmp/tmux"),
                ("TERM", "screen"),
                ("TERM_PROGRAM_VERSION", "3.4"),
                ("NIWATERM_TAB_ID", "t1"),
                ("CLAUDE_CODE_SSE_PORT", "1"),
                ("CLAUDECODE", "1"),
            ]),
            &argv(&["/bin/zsh"]),
            "xterm-256color",
            &[],
            &MAC,
        );
        assert_eq!(get(&env, "PATH"), Some("/bin"));
        assert_eq!(get(&env, "TERM"), Some("xterm-256color"));
        assert_eq!(get(&env, "TERM_PROGRAM"), Some("niwaterm"));
        for key in [
            "TMUX",
            "TERM_PROGRAM_VERSION",
            "NIWATERM_TAB_ID",
            "CLAUDE_CODE_SSE_PORT",
            "CLAUDECODE",
        ] {
            assert_eq!(get(&env, key), None, "{key}");
        }
    }

    #[test]
    fn extra_env_wins() {
        let env = build_env(
            base(&[("NIWATERM_TAB_ID", "launcher")]),
            &argv(&["/bin/zsh"]),
            "xterm-256color",
            &[("NIWATERM_TAB_ID".into(), "mine".into())],
            &MAC,
        );
        assert_eq!(get(&env, "NIWATERM_TAB_ID"), Some("mine"));
    }

    #[test]
    fn fills_lang_only_without_any_locale_var() {
        let env = build_env(base(&[]), &argv(&["zsh"]), "x", &[], &MAC);
        assert_eq!(get(&env, "LANG"), Some("ja_JP.UTF-8"));

        let env = build_env(base(&[("LC_CTYPE", "C")]), &argv(&["zsh"]), "x", &[], &MAC);
        assert_eq!(get(&env, "LANG"), None);

        let env = build_env(base(&[]), &argv(&["zsh"]), "x", &[], &WIN);
        assert_eq!(get(&env, "LANG"), None);
    }

    #[test]
    fn wslenv_lists_injected_vars_for_wsl_tabs() {
        let extra = [("NIWATERM_TAB_ID".to_owned(), "t1".to_owned())];
        let env = build_env(
            base(&[("WSLENV", "USERPROFILE/p:NIWATERM_TAB_ID")]),
            &argv(&["WSL.exe", "-d", "Ubuntu"]),
            "x",
            &extra,
            &WIN,
        );
        assert_eq!(get(&env, "WSLENV"), Some("USERPROFILE/p:NIWATERM_TAB_ID"));

        let env = build_env(base(&[]), &argv(&["wsl.exe"]), "x", &extra, &WIN);
        assert_eq!(get(&env, "WSLENV"), Some("NIWATERM_TAB_ID"));

        let env = build_env(base(&[]), &argv(&["powershell.exe"]), "x", &extra, &WIN);
        assert_eq!(get(&env, "WSLENV"), None);
    }

    #[test]
    fn lang_from_apple_locale_falls_back_when_missing() {
        let exists = |name: &str| name == "ja_JP.UTF-8";
        assert_eq!(
            lang_from_apple_locale(Some("ja_JP\n"), exists),
            "ja_JP.UTF-8"
        );
        assert_eq!(
            lang_from_apple_locale(Some("ja_JP@calendar=japanese"), exists),
            "ja_JP.UTF-8"
        );
        assert_eq!(lang_from_apple_locale(Some("en_JP"), exists), "en_US.UTF-8");
        assert_eq!(lang_from_apple_locale(None, exists), "en_US.UTF-8");
    }
}
