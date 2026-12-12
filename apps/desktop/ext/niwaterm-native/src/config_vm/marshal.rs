//! 設定VMの値とJSONの相互変換。関数は`{"$fn": id}`の目印に置き換え、呼ぶときに引き戻す。

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use rquickjs::{Array, Ctx, Function, Object, Persistent, Value};
use serde_json::{Map, Value as Json};

/// 関数の目印のキー
pub(super) const FN_KEY: &str = "$fn";

/// 設定VMの`niwa`を指す目印（`{"$niwa": true}`）。`keybindings(niwa)`のように、
/// アプリ側から`niwa`を引数で渡す関数のため
pub(super) const NIWA_KEY: &str = "$niwa";

/// これより深い入れ子は循環とみなして打ち切る
const MAX_DEPTH: usize = 64;

/// 設定VMの関数を番号で覚えておく表。番号は作り直した設定VMをまたいでも重ならない
#[derive(Default)]
pub(super) struct Functions {
    map: RefCell<HashMap<u64, Persistent<Function<'static>>>>,
    next: std::cell::Cell<u64>,
}

impl Functions {
    pub(super) fn with_start(start: u64) -> Self {
        Self {
            map: RefCell::default(),
            next: std::cell::Cell::new(start),
        }
    }

    pub(super) fn next_id(&self) -> u64 {
        self.next.get()
    }

    fn register<'js>(&self, ctx: &Ctx<'js>, f: Function<'js>) -> u64 {
        let id = self.next.get();
        self.next.set(id + 1);
        self.map.borrow_mut().insert(id, Persistent::save(ctx, f));
        id
    }

    pub(super) fn get<'js>(&self, ctx: &Ctx<'js>, id: u64) -> Option<Function<'js>> {
        let saved = self.map.borrow().get(&id)?.clone();
        saved.restore(ctx).ok()
    }

    pub(super) fn release(&self, id: u64) {
        self.map.borrow_mut().remove(&id);
    }

    /// Runtimeを捨てる前に呼ぶ。Persistentが残ったままRuntimeを捨てるとQuickJSが落ちる
    pub(super) fn clear(&self) {
        self.map.borrow_mut().clear();
    }
}

/// 設定VMの値をJSONへ。`undefined`のプロパティは落とし、関数は番号を振って目印にする
pub(super) fn to_json<'js>(
    ctx: &Ctx<'js>,
    functions: &Rc<Functions>,
    value: Value<'js>,
) -> Result<Json, String> {
    let mut path = Vec::new();
    convert(ctx, functions, value, &mut path)
}

fn convert<'js>(
    ctx: &Ctx<'js>,
    functions: &Rc<Functions>,
    value: Value<'js>,
    path: &mut Vec<Object<'js>>,
) -> Result<Json, String> {
    if let Some(b) = value.as_bool() {
        return Ok(Json::Bool(b));
    }
    if let Some(i) = value.as_int() {
        return Ok(Json::from(i));
    }
    if let Some(f) = value.as_float() {
        return Ok(serde_json::Number::from_f64(f).map_or(Json::Null, Json::Number));
    }
    if let Some(s) = value.as_string() {
        return s.to_string().map(Json::String).map_err(|e| e.to_string());
    }
    if let Some(f) = value.as_function() {
        let id = functions.register(ctx, f.clone());
        return Ok(Json::Object(Map::from_iter([(
            FN_KEY.to_owned(),
            Json::from(id),
        )])));
    }
    let Some(obj) = value.as_object() else {
        // null・undefined・symbol・bigintはJSONに無いのでnullにする
        return Ok(Json::Null);
    };
    if path.len() >= MAX_DEPTH || path.iter().any(|o| o == obj) {
        return Err("設定の値が循環しているか、入れ子が深すぎます".to_owned());
    }
    // DateのようにtoJSONを持つものはJSON.stringifyと同じくその結果を使う
    if let Ok(to_json_fn) = obj.get::<_, Function>("toJSON") {
        let converted: Value = to_json_fn
            .call((rquickjs::function::This(obj.clone()),))
            .map_err(|e| e.to_string())?;
        if converted.as_object().is_none_or(|o| o != obj) {
            return convert(ctx, functions, converted, path);
        }
    }
    path.push(obj.clone());
    let out = if let Some(arr) = obj.as_array() {
        let mut items = Vec::with_capacity(arr.len());
        for item in arr.iter::<Value>() {
            items.push(convert(
                ctx,
                functions,
                item.map_err(|e| e.to_string())?,
                path,
            )?);
        }
        Json::Array(items)
    } else {
        let mut map = Map::new();
        for entry in obj.props::<String, Value>() {
            let (key, v) = entry.map_err(|e| e.to_string())?;
            if v.is_undefined() {
                continue;
            }
            map.insert(key, convert(ctx, functions, v, path)?);
        }
        Json::Object(map)
    };
    path.pop();
    Ok(out)
}

/// JSONを設定VMの値へ。関数の目印は覚えている関数へ戻す（知らない番号はnull）
pub(super) fn from_json<'js>(
    ctx: &Ctx<'js>,
    functions: &Functions,
    json: &Json,
) -> rquickjs::Result<Value<'js>> {
    Ok(match json {
        Json::Null => Value::new_null(ctx.clone()),
        Json::Bool(b) => Value::new_bool(ctx.clone(), *b),
        Json::Number(n) => match n.as_i64().and_then(|i| i32::try_from(i).ok()) {
            Some(i) => Value::new_int(ctx.clone(), i),
            None => Value::new_float(ctx.clone(), n.as_f64().unwrap_or(f64::NAN)),
        },
        Json::String(s) => rquickjs::String::from_str(ctx.clone(), s)?.into_value(),
        Json::Array(items) => {
            let arr = Array::new(ctx.clone())?;
            for (i, item) in items.iter().enumerate() {
                arr.set(i, from_json(ctx, functions, item)?)?;
            }
            arr.into_value()
        }
        Json::Object(map) => {
            if let Some(id) = function_id(map) {
                return Ok(functions
                    .get(ctx, id)
                    .map_or_else(|| Value::new_null(ctx.clone()), Function::into_value));
            }
            if map.len() == 1 && map.get(NIWA_KEY) == Some(&Json::Bool(true)) {
                return ctx.globals().get("niwa");
            }
            let obj = Object::new(ctx.clone())?;
            for (k, v) in map {
                obj.set(k.as_str(), from_json(ctx, functions, v)?)?;
            }
            obj.into_value()
        }
    })
}

/// `{"$fn": id}`ならその番号
pub(super) fn function_id(map: &Map<String, Json>) -> Option<u64> {
    if map.len() != 1 {
        return None;
    }
    map.get(FN_KEY)?.as_u64()
}
