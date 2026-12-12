// アプリ名（wip/daily）をビルド時に焼き込む。パッケージ版はショートカットから環境変数なしで
// 起動されるため、実行時の環境変数では見分けられない
fn main() {
    println!("cargo:rerun-if-env-changed=NIWATERM_APP_NAME");
    let name = std::env::var("NIWATERM_APP_NAME").unwrap_or_default();
    let variant = match name.as_str() {
        "" | "niwaterm-wip" => "niwaterm-wip",
        "niwaterm-daily" => "niwaterm-daily",
        other => panic!("NIWATERM_APP_NAMEはniwaterm-wipかniwaterm-dailyのどちらか: {other}"),
    };
    println!("cargo:rustc-env=NIWATERM_APP_VARIANT={variant}");
}
