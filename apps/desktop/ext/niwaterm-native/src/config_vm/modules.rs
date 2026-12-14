//! 設定ファイルのモジュール解決と読み込み。TypeScriptはoxcで型を剥がしてからQuickJSへ渡す。

use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    rc::Rc,
};

use oxc::{
    allocator::Allocator,
    codegen::Codegen,
    parser::Parser,
    semantic::SemanticBuilder,
    span::SourceType,
    transformer::{JsxOptions, JsxRuntime, TransformOptions, Transformer},
};
use rquickjs::{
    Ctx, Module,
    loader::{ImportAttributes, Loader, Resolver},
    module::Declared,
};

/// アプリが持つ`@niwaterm/config`へ解決させるパッケージ名
pub(super) const CONFIG_PACKAGE: &str = "@niwaterm/config";

/// 拡張子を省いたimportで試す順。`@niwaterm/config`のソースも拡張子なしで相対importしている
const EXTENSIONS: [&str; 6] = ["ts", "mts", "tsx", "js", "mjs", "json"];

/// JSXの変換先（`@niwaterm/config/jsx-runtime`）。`.tsx`のJSXはここの`jsx`を呼んでUI部品の木になる
const JSX_RUNTIME: &str = "@niwaterm/config/jsx-runtime";

/// TypeScript・JSX（と新しめの構文）をQuickJSが読めるJavaScriptへ変換する
pub(super) fn transpile(path: &Path, source: &str) -> Result<String, String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path)
        .unwrap_or_default()
        .with_module(true);
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if let Some(err) = parsed.diagnostics.into_iter().next() {
        return Err(describe(source, &err));
    }
    let mut program = parsed.program;
    // const enumの値を埋め込むため、変換前に意味解析しておく
    let scoping = SemanticBuilder::new()
        .with_enum_eval(true)
        .build(&program)
        .semantic
        .into_scoping();
    let options = TransformOptions {
        jsx: JsxOptions {
            runtime: JsxRuntime::Automatic,
            import_source: Some(CONFIG_PACKAGE.to_owned()),
            // Reactのコンポーネント向けの補助で、UI部品の関数には要らない
            display_name_plugin: false,
            ..JsxOptions::enable()
        },
        ..TransformOptions::default()
    };
    let ret =
        Transformer::new(&allocator, path, &options).build_with_scoping(scoping, &mut program);
    if let Some(err) = ret.diagnostics.into_iter().next() {
        return Err(describe(source, &err));
    }
    Ok(Codegen::new().build(&program).code)
}

/// 変換時の誤りを`3行目12桁目: Unexpected token`の形にする。ファイル名はQuickJSの読み込みエラーが前に付ける
fn describe(source: &str, err: &oxc::diagnostics::OxcDiagnostic) -> String {
    let Some(offset) = err
        .labels
        .first()
        .map(|l| (l.offset() as usize).min(source.len()))
    else {
        return err.message.to_string();
    };
    let before = source.get(..offset).unwrap_or(source);
    let line = before.matches('\n').count() + 1;
    let column = before.rsplit('\n').next().map_or(0, |l| l.chars().count()) + 1;
    format!("{line}行目{column}桁目: {}", err.message)
}
/// `p`そのもの、拡張子を足したもの、ディレクトリなら`index.*`の順に、あるファイルを探す
fn find_file(p: &Path) -> Option<PathBuf> {
    if p.is_file() {
        return Some(p.to_path_buf());
    }
    let name = p.file_name()?.to_string_lossy().into_owned();
    for ext in EXTENSIONS {
        let candidate = p.with_file_name(format!("{name}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if p.is_dir() {
        for ext in EXTENSIONS {
            let candidate = p.join(format!("index.{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// `node_modules`のパッケージのESMの入口。`exports`の`"."`（`import`・`default`）→`module`→`main`の順
fn package_entry(dir: &Path) -> Option<PathBuf> {
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("package.json")).ok()?).ok()?;
    let exports = manifest.get("exports").map(|e| match e.get(".") {
        Some(dot) => dot,
        None => e,
    });
    let from_exports = exports.and_then(|e| match e {
        serde_json::Value::String(s) => Some(s.as_str()),
        serde_json::Value::Object(o) => ["import", "default"]
            .iter()
            .find_map(|k| o.get(*k).and_then(serde_json::Value::as_str)),
        _ => None,
    });
    let entry = from_exports
        .or_else(|| manifest.get("module").and_then(serde_json::Value::as_str))
        .or_else(|| manifest.get("main").and_then(serde_json::Value::as_str))
        .unwrap_or("index.js");
    find_file(&dir.join(entry))
}

/// importの指定から読むファイルを決める。`base`はimportしている側のファイル
pub(super) fn resolve(
    package_entry_path: &Path,
    base: &str,
    name: &str,
) -> Result<PathBuf, String> {
    if name == CONFIG_PACKAGE {
        return Ok(package_entry_path.to_path_buf());
    }
    if name == JSX_RUNTIME {
        // パッケージのソースは平らに置かれる（mise.tomlのnsh:package）ので、入口の隣にある
        return Ok(package_entry_path.with_file_name("jsx-runtime.ts"));
    }
    if name.starts_with("node:") || name.starts_with("bun:") {
        return Err(format!(
            "{name}は設定ファイルから使えません（設定ファイルはBun・Node.jsではなく専用のJavaScriptで動きます）"
        ));
    }
    let base_dir = Path::new(base).parent().unwrap_or(Path::new("."));
    let relative = name.starts_with("./") || name.starts_with("../");
    if relative || Path::new(name).is_absolute() {
        // シンボリックリンクはたどらず、リンクの置き場所を基準に解決する。dotfilesで
        // niwaterm.config.tsだけをリンクしていても、隣のファイルを相対importできるように
        return find_file(&base_dir.join(name)).ok_or_else(|| format!("{name}が見つかりません"));
    }
    // パッケージ名（`@scope/name`まで）とその下のパス
    let mut parts = name.splitn(if name.starts_with('@') { 3 } else { 2 }, '/');
    let package: String = if name.starts_with('@') {
        format!(
            "{}/{}",
            parts.next().unwrap_or(""),
            parts.next().unwrap_or("")
        )
    } else {
        parts.next().unwrap_or("").to_owned()
    };
    let subpath = parts.next();
    for dir in base_dir.ancestors() {
        let package_dir = dir.join("node_modules").join(&package);
        if !package_dir.is_dir() {
            continue;
        }
        let found = match subpath {
            Some(sub) => find_file(&package_dir.join(sub)),
            None => package_entry(&package_dir),
        };
        return found.ok_or_else(|| format!("{name}の入口が見つかりません"));
    }
    Err(format!(
        "{name}が見つかりません（node_modulesにありません）"
    ))
}

/// QuickJSのモジュール名にするパス。区切りを`/`へ揃える（Windowsの`\`はJSの文字列で扱いにくい）
pub(super) fn module_name(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

pub(super) struct ConfigResolver {
    pub(super) package_entry: PathBuf,
}

impl Resolver for ConfigResolver {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        resolve(&self.package_entry, base, name)
            .map(|p| module_name(&p))
            .map_err(|msg| rquickjs::Error::new_resolving_message(base, name, msg))
    }
}

/// 読み込んだファイルを`files`へ記録しながら、TS・JS・JSONをモジュールとして宣言する
pub(super) struct ConfigLoader {
    pub(super) files: Rc<RefCell<Vec<PathBuf>>>,
}

impl Loader for ConfigLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, Declared>> {
        let path = PathBuf::from(name);
        let source = std::fs::read_to_string(&path)
            .map_err(|e| rquickjs::Error::new_loading_message(name, e.to_string()))?;
        self.files.borrow_mut().push(path.clone());
        let code = if path.extension().is_some_and(|e| e == "json") {
            format!("export default {source};")
        } else {
            transpile(&path, &source)
                .map_err(|msg| rquickjs::Error::new_loading_message(name, msg))?
        };
        Module::declare(ctx.clone(), name, code)
    }
}
