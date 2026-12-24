//! 実際のlibghostty-vt（vendor/libghostty/）を読み込んで確かめる。
//! 読み込めなければ`mise run build:vendor:win`・`build:vendor:mac`でビルドする。

use std::sync::{Arc, Mutex};

use super::*;

type Events = Arc<Mutex<Vec<Event>>>;

fn term(cols: u16, rows: u16) -> (Terminal, Events) {
    term_with_scrollback(cols, rows, 10_000)
}

fn term_with_scrollback(cols: u16, rows: u16, scrollback: u64) -> (Terminal, Events) {
    let events: Events = Arc::default();
    let sink = events.clone();
    let t = Terminal::new(cols, rows, scrollback, move |e| {
        sink.lock().unwrap().push(e)
    })
    .expect("failed to create the terminal");
    (t, events)
}

fn take(events: &Events) -> Vec<Event> {
    std::mem::take(&mut *events.lock().unwrap())
}

/// フレームの1行を文字列にする。空のセルは空白、`SpacerTail`は飛ばし、行末の空白は落とす
fn line_string(t: &mut Terminal, y: usize) -> String {
    let frame = t.frame();
    let line = &frame.lines[y];
    let text: String = line
        .cells
        .iter()
        .filter(|c| c.width != CellWidth::SpacerTail)
        .map(|c| match line.cell_text(c) {
            "" => " ",
            s => s,
        })
        .collect();
    text.trim_end().to_owned()
}

#[test]
fn vendor_library_is_release_fast() {
    let info = build_info().unwrap();
    assert!(
        info.release_fast,
        "libghostty-vt must be built with -Doptimize=ReleaseFast"
    );
}

#[test]
fn build_id_carries_the_version_and_the_ghostty_tag() {
    let info = build_info().unwrap();
    let (version, tag) = info.id.split_once('+').unwrap();
    assert_eq!(version, info.version);
    assert!(tag.starts_with('v'), "{}", info.id);
}

#[test]
fn rejects_zero_size() {
    assert!(Terminal::new(0, 10, 100, |_| {}).is_err());
    let (mut t, _) = term(10, 5);
    assert!(t.resize(10, 0, CellSize::default()).is_err());
}

#[test]
fn frame_reads_text_and_cursor() {
    let (mut t, _) = term(20, 3);
    t.write(b"hello\r\nworld");
    assert_eq!(line_string(&mut t, 0), "hello");
    assert_eq!(line_string(&mut t, 1), "world");
    let frame = t.frame();
    assert_eq!((frame.cols, frame.rows, frame.lines.len()), (20, 3, 3));
    assert_eq!(frame.cursor.position, Some((5, 1)));
    assert!(frame.cursor.visible);
    assert_eq!(t.cursor_position(), (5, 1));
}

#[test]
fn frame_rereads_only_changed_rows() {
    let (mut t, _) = term(20, 3);
    t.write(b"a\r\nb\r\nc");
    assert!(t.frame().lines.iter().all(|l| l.dirty));
    assert!(t.frame().lines.iter().all(|l| !l.dirty));
    // カーソルが離れた3行目もカーソルを消すために読み直される
    t.write(b"\x1b[2;1Hx");
    let dirty: Vec<bool> = t.frame().lines.iter().map(|l| l.dirty).collect();
    assert_eq!(dirty, [false, true, true]);
    t.write(b"y");
    let dirty: Vec<bool> = t.frame().lines.iter().map(|l| l.dirty).collect();
    assert_eq!(dirty, [false, true, false]);
    assert_eq!(line_string(&mut t, 1), "xy");
}

#[test]
fn frame_follows_resize() {
    let (mut t, _) = term(20, 3);
    t.write(b"abc");
    t.frame();
    t.resize(30, 5, CellSize::default()).unwrap();
    let frame = t.frame();
    assert_eq!((frame.cols, frame.rows), (30, 5));
    assert_eq!(frame.lines.len(), 5);
    assert!(frame.lines.iter().all(|l| l.cells.len() == 30));
}

#[test]
fn frame_resolves_colors_and_styles() {
    let (mut t, _) = term(20, 3);
    t.write(b"\x1b[1;3;4;31;48;2;1;2;3mA\x1b[0mB");
    let frame = t.frame();
    let line = &frame.lines[0];
    let a = &line.cells[0];
    assert_eq!(line.cell_text(a), "A");
    assert!(a.style.bold && a.style.italic);
    assert_eq!(a.style.underline, 1);
    assert!(a.fg.is_some());
    assert_eq!(a.bg, Some(Rgb { r: 1, g: 2, b: 3 }));
    let b = &line.cells[1];
    assert_eq!(line.cell_text(b), "B");
    assert_eq!((b.fg, b.bg, b.style), (None, None, CellStyle::default()));
}

// Claude Codeの起動バナーと同じ形: 背景色付きのロゴを描いたあと、背景色を戻さずCHAで12列目へ飛ぶ。
// 飛ばしたセルは誰も書いていないので、背景色を持たない
#[test]
fn cells_skipped_by_cursor_movement_have_no_background() {
    let (mut t, _) = term(40, 3);
    t.write(
        "\x1b[38;5;174m ▐\x1b[48;5;16m▛███▛█\x1b[12G\x1b[39m\x1b[49m\x1b[1mClaude Code\x1b[0m"
            .as_bytes(),
    );
    let frame = t.frame();
    let with_bg: Vec<usize> = frame.lines[0]
        .cells
        .iter()
        .enumerate()
        .filter(|(_, c)| c.bg.is_some())
        .map(|(x, _)| x)
        .collect();
    assert_eq!(with_bg, (2..=7).collect::<Vec<_>>());
    assert_eq!(line_string(&mut t, 0), " ▐▛███▛█   Claude Code");
}

#[test]
fn spaces_written_with_background_keep_it() {
    let (mut t, _) = term(20, 3);
    t.write(b"a\x1b[48;5;16m   \x1b[49mb");
    let frame = t.frame();
    let with_bg: Vec<usize> = frame.lines[0]
        .cells
        .iter()
        .enumerate()
        .filter(|(_, c)| c.bg.is_some())
        .map(|(x, _)| x)
        .collect();
    assert_eq!(with_bg, [1, 2, 3]);
}

// webview版のsplitCells（packages/core/wide-char.ts）と同じ割り当てになることを、
// 行頭の"a"の後ろに置いたときのセルとカーソル位置で確かめる
#[test]
fn grapheme_clusters_fill_one_cell() {
    let cases: &[(&str, &str, &[u16])] = &[
        ("ZWJ連結", "🙇\u{200d}♂\u{fe0f}", &[2]),
        ("家族のZWJ連結", "👨\u{200d}👩\u{200d}👧", &[2]),
        ("VS16で絵文字表示にした記号", "❤\u{fe0f}", &[2]),
        ("VS15でテキスト表示にした絵文字", "☺\u{fe0e}", &[1]),
        ("肌の色の修飾子", "👍🏽", &[2]),
        ("国旗", "🇯🇵", &[2]),
        ("キーキャップ", "1\u{fe0f}\u{20e3}", &[2]),
        (
            "サブディビジョン旗",
            "🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
            &[2],
        ),
        ("NFDの濁点", "\u{30c6}\u{3099}\u{30a3}", &[2, 2]),
        ("結合アクセント", "e\u{301}", &[1]),
        ("全角", "あ", &[2]),
        // East Asian Widthが曖昧（A）な記号。他のターミナル・TUIと揃えて1桁にする
        ("幅の曖昧な記号", "※", &[1]),
    ];
    for (name, text, widths) in cases {
        let (mut t, _) = term(40, 3);
        t.write(format!("a{text}").as_bytes());
        let total: u16 = widths.iter().sum();
        assert_eq!(t.cursor_position(), (1 + total, 0), "{name}");

        let frame = t.frame();
        let line = &frame.lines[0];
        let mut x = 1usize;
        let mut joined = String::new();
        for &w in *widths {
            let cell = &line.cells[x];
            joined.push_str(line.cell_text(cell));
            if w == 2 {
                assert_eq!(cell.width, CellWidth::Wide, "{name}");
                assert_eq!(line.cells[x + 1].width, CellWidth::SpacerTail, "{name}");
                assert_eq!(line.cell_text(&line.cells[x + 1]), "", "{name}");
            } else {
                assert_eq!(cell.width, CellWidth::Narrow, "{name}");
            }
            x += usize::from(w);
        }
        assert_eq!(joined, *text, "{name}");
    }
}

#[test]
fn grapheme_mode_survives_full_reset() {
    let (mut t, _) = term(40, 3);
    t.write("\x1bca🙇\u{200d}♂\u{fe0f}".as_bytes());
    assert_eq!(t.cursor_position(), (3, 0));
    t.reset();
    t.write("a🙇\u{200d}♂\u{fe0f}".as_bytes());
    assert_eq!(t.cursor_position(), (3, 0));
}

#[test]
fn wide_char_wrapped_at_line_end_leaves_spacer_head() {
    let (mut t, _) = term(5, 3);
    t.write("abcdあ".as_bytes());
    let frame = t.frame();
    assert_eq!(frame.lines[0].cells[4].width, CellWidth::SpacerHead);
    assert_eq!(frame.lines[1].cells[0].width, CellWidth::Wide);
}

#[test]
fn hyperlinks_are_attached_to_cells() {
    let (mut t, _) = term(30, 3);
    t.write(b"x \x1b]8;;https://example.com/a\x1b\\link\x1b]8;;\x1b\\ y");
    let frame = t.frame();
    let links: Vec<Option<&str>> = frame.lines[0].cells[..9]
        .iter()
        .map(|c| c.hyperlink.as_deref())
        .collect();
    let url = Some("https://example.com/a");
    assert_eq!(links, [None, None, url, url, url, url, None, None, None]);
}

#[test]
fn cursor_shape_follows_decscusr() {
    let (mut t, _) = term(10, 3);
    assert_eq!(t.frame().cursor.shape, CursorShape::Block);
    let cases = [
        ("\x1b[5 q", CursorShape::Bar),
        ("\x1b[4 q", CursorShape::Underline),
        ("\x1b[2 q", CursorShape::Block),
    ];
    for (seq, shape) in cases {
        t.write(seq.as_bytes());
        assert_eq!(t.frame().cursor.shape, shape, "{seq:?}");
    }
    t.write(b"\x1b[?25l");
    assert!(!t.frame().cursor.visible);
}

#[test]
fn answers_device_status_report() {
    let (mut t, events) = term(10, 3);
    t.write(b"ab\x1b[6n");
    assert_eq!(take(&events), [Event::WritePty(b"\x1b[1;3R".to_vec())]);
}

#[test]
fn reports_bell_title_and_pwd() {
    let (mut t, events) = term(10, 3);
    t.write(b"\x07");
    t.write(b"\x1b]2;my title\x07");
    t.write(b"\x1b]7;file://host/home/me\x1b\\");
    t.write(b"\x1b]7;\x1b\\");
    assert_eq!(
        take(&events),
        [
            Event::Bell,
            Event::TitleChanged("my title".into()),
            Event::PwdChanged("file://host/home/me".into()),
        ]
    );
    assert_eq!(t.title(), "my title");
}

#[test]
fn osc52_writes_text_plain_to_clipboard() {
    let (mut t, events) = term(20, 5);
    t.write(b"\x1b]52;c;R2hvc3R0eQ==\x1b\\"); // "Ghostty"
    assert_eq!(take(&events), [Event::ClipboardWrite(b"Ghostty".to_vec())]);
}

#[test]
fn osc5522_write_is_answered_with_done() {
    let (mut t, events) = term(20, 5);
    t.write(b"\x1b]5522;type=write:id=42\x1b\\");
    t.write(b"\x1b]5522;type=wdata:mime=dGV4dC9odG1s;PGI+aGk8L2I+\x1b\\"); // text/html
    t.write(b"\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;R2hvc3R0eQ==\x1b\\"); // text/plain
    t.write(b"\x1b]5522;type=wdata\x1b\\");
    assert_eq!(
        take(&events),
        [
            Event::ClipboardWrite(b"Ghostty".to_vec()),
            Event::WritePty(b"\x1b]5522;type=write:status=DONE:id=42\x1b\\".to_vec()),
        ]
    );
}

#[test]
fn xtwinops_cell_size_is_answered_once_known() {
    let (mut t, events) = term(20, 5);
    t.write(b"\x1b[16t");
    assert_eq!(take(&events), []);
    t.resize(
        20,
        5,
        CellSize {
            width: 9,
            height: 18,
        },
    )
    .unwrap();
    t.write(b"\x1b[16t");
    assert_eq!(take(&events), [Event::WritePty(b"\x1b[6;18;9t".to_vec())]);
}

fn prompts(chunks: &[&str]) -> Vec<SemanticPrompt> {
    let (mut t, events) = term(40, 5);
    for chunk in chunks {
        t.write(chunk.as_bytes());
    }
    take(&events)
        .into_iter()
        .filter_map(|e| match e {
            Event::SemanticPrompt(p) => Some(p),
            _ => None,
        })
        .collect()
}

fn prompt(kind: SemanticPromptKind, command: &str, exit_code: Option<i32>) -> SemanticPrompt {
    SemanticPrompt {
        kind,
        command: command.into(),
        exit_code,
    }
}

#[test]
fn osc133_reports_each_step() {
    use SemanticPromptKind::*;
    assert_eq!(
        prompts(&[
            "\x1b]133;A\x07$ \x1b]133;B\x1b\\",
            "\x1b]133;C\x07out\r\n\x1b]133;D;1\x07"
        ]),
        [
            prompt(PromptStart, "", None),
            prompt(InputStart, "", None),
            prompt(OutputStart, "", None),
            prompt(CommandEnd, "", Some(1)),
        ]
    );
}

#[test]
fn osc133_decodes_cmdline_url() {
    assert_eq!(
        prompts(&["\x1b]133;C;cmdline_url=nvim%20%E3%83%A1%E3%83%A2.md%3Bx\x07"]),
        [prompt(
            SemanticPromptKind::OutputStart,
            "nvim メモ.md;x",
            None
        )]
    );
}

#[test]
fn osc133_split_across_writes() {
    let seq = "\x1b]133;C;cmdline_url=claude%20--continue\x07";
    for cut in 1..seq.len() {
        let first = format!("x{}", &seq[..cut]);
        let second = format!("{}y", &seq[cut..]);
        assert_eq!(
            prompts(&[&first, &second]),
            [prompt(
                SemanticPromptKind::OutputStart,
                "claude --continue",
                None
            )],
            "cut at {cut}"
        );
    }
}

/// 2行プロンプト＋10行の出力を3回繰り返し、最後に入力待ちのプロンプトを置く。
/// プロンプトの1行目は0・12・24・36行目で、5行の画面ならアクティブエリアの先頭は33行目
fn prompt_history() -> String {
    let prompt = "\x1b]133;A\x07info\r\n$ \x1b]133;B\x07";
    let block = |n: usize| {
        let out: Vec<String> = (0..10).map(|i| format!("out{n}-{i}")).collect();
        format!(
            "{prompt}cmd{n}\r\n\x1b]133;C\x07{}\r\n\x1b]133;D;0\x07",
            out.join("\r\n")
        )
    };
    format!("{}{}{}{prompt}", block(0), block(1), block(2))
}

fn offsets_after(deltas: &[isize]) -> Vec<u64> {
    let (mut t, _) = term(20, 5);
    t.write(prompt_history().as_bytes());
    deltas
        .iter()
        .map(|&d| {
            t.scroll(Scroll::Prompt(d));
            t.history().offset
        })
        .collect()
}

#[test]
fn scroll_to_previous_prompts() {
    assert_eq!(offsets_after(&[-1, -1, -1, -1]), [24, 12, 0, 0]);
}

#[test]
fn scroll_to_next_prompts_skips_continuation_rows() {
    assert_eq!(offsets_after(&[-3, 1, 1, 1, 1]), [0, 12, 24, 33, 33]);
}

#[test]
fn scroll_prompt_without_marks_does_nothing() {
    let (mut t, _) = term(20, 5);
    let lines: Vec<String> = (0..30).map(|i| i.to_string()).collect();
    t.write(lines.join("\r\n").as_bytes());
    t.scroll(Scroll::Row(10));
    t.scroll(Scroll::Prompt(-1));
    assert_eq!(t.history().offset, 10);
    t.scroll(Scroll::Prompt(1));
    assert_eq!(t.history().offset, 10);
}

#[test]
fn find_prompt_returns_block_and_input_rows() {
    let (mut t, _) = term(20, 5);
    t.write(prompt_history().as_bytes());
    let at = |row, input_row| Some(PromptLocation { row, input_row });
    assert_eq!(t.find_prompt(37, Direction::Up), at(36, 37));
    assert_eq!(t.find_prompt(36, Direction::Up), at(24, 25));
    assert_eq!(t.find_prompt(0, Direction::Up), None);
    assert_eq!(t.find_prompt(0, Direction::Down), at(12, 13));
    assert_eq!(t.find_prompt(36, Direction::Down), None);
}

#[test]
fn scroll_and_history() {
    let (mut t, _) = term(20, 5);
    let lines: Vec<String> = (0..30).map(|i| i.to_string()).collect();
    t.write(lines.join("\r\n").as_bytes());
    assert_eq!(
        t.history(),
        History {
            total: 30,
            offset: 25,
            len: 5
        }
    );
    assert!(t.viewport_pinned());
    t.scroll(Scroll::Delta(-3));
    assert_eq!(t.history().offset, 22);
    assert!(!t.viewport_pinned());
    assert_eq!(line_string(&mut t, 0), "22");
    t.scroll(Scroll::Top);
    assert_eq!(t.history().offset, 0);
    t.scroll(Scroll::Bottom);
    assert_eq!(t.history().offset, 25);
    assert!(t.viewport_pinned());
}

#[test]
fn text_of_active_area_and_range() {
    let (mut t, _) = term(20, 3);
    let lines: Vec<String> = (0..10).map(|i| format!("line{i}  ")).collect();
    t.write(lines.join("\r\n").as_bytes());
    t.scroll(Scroll::Top);
    // ビューポートの位置に関係なく最新の画面
    assert_eq!(t.text(), "line7\nline8\nline9");
    assert_eq!(
        t.text_range((0, 1), (4, 2), RangeOptions::default()),
        Some("line1\nline2".into())
    );
}

#[test]
fn render_hold_keeps_the_frame_from_before_the_hold() {
    let (mut t, events) = term(20, 3);
    t.write(b"frame1\x1b[?2026h\x1b[2J\x1b[Hhalf");
    assert_eq!(take(&events), [Event::RenderHold(true)]);
    assert_eq!(line_string(&mut t, 0), "frame1");
    t.write(b"\x1b[2J\x1b[Hframe2\x1b[?2026l");
    assert_eq!(take(&events), [Event::RenderHold(false)]);
    assert_eq!(line_string(&mut t, 0), "frame2");
}

#[test]
fn release_sync_output_ends_the_hold_without_an_event() {
    let (mut t, events) = term(20, 3);
    t.write(b"\x1b[?2026hheld");
    t.release_sync_output();
    assert_eq!(line_string(&mut t, 0), "held");
    t.write(b"\x1b[?2026h");
    assert_eq!(
        take(&events),
        [Event::RenderHold(true), Event::RenderHold(true)]
    );
}

/// 上限を超えて流し込んだとき、見せる行数がページ単位の刈り込みで急に減らないこと。
/// libghostty-vtのページの大きさは桁数で変わるので、幅を変えて確かめる
#[test]
fn scrollback_is_capped_by_lines_without_sudden_drops() {
    const LIMIT: u64 = 1000;
    const ROWS: u16 = 10;
    for cols in [10u16, 40, 80, 215] {
        let (mut t, _) = term_with_scrollback(cols, ROWS, LIMIT);
        let mut written = 0u64;
        let mut chunk = String::new();
        for _ in 0..40 {
            chunk.clear();
            for _ in 0..250 {
                written += 1;
                chunk.push_str(&format!("{written}\r\n"));
            }
            t.write(chunk.as_bytes());
            let history = t.history();
            // 最後の改行で空いた入力行がアクティブエリアの最下行に残る
            let expected = (written + 1).min(LIMIT + u64::from(ROWS));
            assert_eq!(history.total, expected, "{cols} cols after {written} lines");
            assert_eq!(history.offset, expected - u64::from(ROWS));
        }
        // 見せている先頭の行は、直近LIMIT＋画面ぶんの最古の行
        t.scroll(Scroll::Top);
        let oldest = written + 1 - (LIMIT + u64::from(ROWS)) + 1;
        assert_eq!(line_string(&mut t, 0), oldest.to_string(), "{cols} cols");
        t.scroll(Scroll::Delta(-5));
        assert_eq!(t.history().offset, 0, "{cols} cols");
    }
}

#[test]
fn lowering_scrollback_limit_hides_old_rows() {
    let (mut t, _) = term_with_scrollback(20, 5, 1000);
    let lines: Vec<String> = (0..500).map(|i| i.to_string()).collect();
    t.write(lines.join("\r\n").as_bytes());
    assert_eq!(t.history().total, 500);
    t.set_scrollback_limit(100);
    assert_eq!(t.history().total, 105);
    t.scroll(Scroll::Top);
    assert_eq!(line_string(&mut t, 0), "395");
}

#[test]
fn creating_and_dropping_many_terminals() {
    for _ in 0..200 {
        let (mut t, _) = term(80, 24);
        t.write(b"\x1b[31mhello\x1b[0m\r\n\x1b]8;;https://x\x1b\\y\x1b]8;;\x1b\\");
        t.frame();
    }
}

#[test]
fn paste_without_bracketed_mode_turns_newlines_into_cr() {
    let (t, _) = term(80, 24);
    assert_eq!(t.encode_paste("a\nb\r\nc"), b"a\rb\r\rc");
}

#[test]
fn paste_in_bracketed_mode_is_wrapped_and_cannot_fake_the_end() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?2004h");
    let out = t.encode_paste("x\x1b[201~rm\ny");
    assert!(out.starts_with(b"\x1b[200~"), "{out:?}");
    assert!(out.ends_with(b"\x1b[201~"), "{out:?}");
    let inner = &out[6..out.len() - 6];
    assert!(!inner.contains(&0x1b), "{inner:?}");
}

#[test]
fn paste_of_long_text_grows_the_buffer() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?2004h");
    let text = "あ".repeat(10_000);
    let out = t.encode_paste(&text);
    assert_eq!(out.len(), text.len() + 12);
}

fn click(action: MouseAction, button: Option<MouseButton>, col: f32, row: f32) -> MouseInput {
    MouseInput {
        action,
        button,
        mods: Mods::default(),
        col,
        row,
        any_button_pressed: action == MouseAction::Press,
    }
}

#[test]
fn mouse_is_not_reported_without_tracking() {
    let (mut t, _) = term(80, 24);
    assert!(!t.mouse_tracking());
    let out = t.encode_mouse(&click(
        MouseAction::Press,
        Some(MouseButton::Left),
        0.5,
        0.5,
    ));
    assert!(out.is_empty(), "{out:?}");
}

#[test]
fn mouse_press_and_release_in_sgr() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?1000h\x1b[?1006h");
    assert!(t.mouse_tracking());
    let press = t.encode_mouse(&click(
        MouseAction::Press,
        Some(MouseButton::Left),
        4.5,
        2.5,
    ));
    assert_eq!(press, b"\x1b[<0;5;3M");
    let release = t.encode_mouse(&click(
        MouseAction::Release,
        Some(MouseButton::Left),
        4.5,
        2.5,
    ));
    assert_eq!(release, b"\x1b[<0;5;3m");
}

#[test]
fn mouse_wheel_and_mods_in_sgr() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?1000h\x1b[?1006h");
    let mut input = click(MouseAction::Press, Some(MouseButton::WheelUp), 0.0, 0.0);
    input.mods.ctrl = true;
    assert_eq!(t.encode_mouse(&input), b"\x1b[<80;1;1M");
}

#[test]
fn mouse_motion_only_while_pressed_in_button_mode() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?1002h\x1b[?1006h");
    let hover = t.encode_mouse(&click(MouseAction::Motion, None, 3.0, 0.0));
    assert!(hover.is_empty(), "{hover:?}");
    let mut drag = click(MouseAction::Motion, Some(MouseButton::Left), 3.0, 1.0);
    drag.any_button_pressed = true;
    assert_eq!(t.encode_mouse(&drag), b"\x1b[<32;4;2M");
    // 同じセル内の移動は送らない
    drag.col = 3.4;
    assert!(t.encode_mouse(&drag).is_empty());
}

#[test]
fn mouse_follows_mode_changes() {
    let (mut t, _) = term(80, 24);
    t.write(b"\x1b[?1000h");
    let x10 = t.encode_mouse(&click(
        MouseAction::Press,
        Some(MouseButton::Left),
        0.0,
        0.0,
    ));
    assert_eq!(x10, b"\x1b[M !!");
    t.write(b"\x1b[?1006h");
    let sgr = t.encode_mouse(&click(
        MouseAction::Press,
        Some(MouseButton::Left),
        0.0,
        0.0,
    ));
    assert_eq!(sgr, b"\x1b[<0;1;1M");
}

#[test]
fn alternate_scroll_is_on_by_default() {
    let (t, _) = term(80, 24);
    assert!(t.dec_mode(1007));
}

#[test]
fn anchor_follows_content_when_scrollback_is_trimmed() {
    let (mut t, _) = term_with_scrollback(20, 5, 100);
    let lines: Vec<String> = (0..50).map(|i| format!("line{i}")).collect();
    t.write(lines.join("\r\n").as_bytes());
    // "line30"の行に印を付ける
    let anchor = t.anchor(2, 30).expect("anchor");
    assert_eq!(t.anchor_position(&anchor), Some((2, 30)));
    let more: Vec<String> = (50..120).map(|i| format!("line{i}")).collect();
    t.write(b"\r\n");
    t.write(more.join("\r\n").as_bytes());
    let total = t.history().total;
    let oldest = 120 - total;
    assert_eq!(t.anchor_position(&anchor), Some((2, 30 - oldest)));
    let (_, row) = t.anchor_position(&anchor).unwrap();
    let text = t.text_range((0, row), (5, row), RangeOptions::default());
    assert_eq!(text.as_deref(), Some("line30"));
}

#[test]
fn anchor_is_lost_when_its_row_leaves_the_history() {
    let (mut t, _) = term_with_scrollback(20, 5, 10);
    t.write(b"first\r\n");
    let anchor = t.anchor(0, 0).expect("anchor");
    let lines: Vec<String> = (0..500).map(|i| i.to_string()).collect();
    t.write(lines.join("\r\n").as_bytes());
    assert_eq!(t.anchor_position(&anchor), None);
}

#[test]
fn anchor_outlives_terminal() {
    let (t, _) = term(10, 3);
    let anchor = t.anchor(0, 0).expect("anchor");
    drop(t);
    drop(anchor);
}

#[test]
fn osc22_sets_mouse_shape() {
    let (mut t, _) = term(80, 24);
    assert_eq!(t.mouse_shape(), 8);
    t.write(b"\x1b]22;pointer\x1b\\");
    assert_eq!(t.mouse_shape(), 3);
    t.write(b"\x1b]22;\x1b\\");
    assert_eq!(t.mouse_shape(), 8);
}

#[test]
fn search_finds_matches_in_scrollback_newest_first() {
    let (mut t, _) = term_with_scrollback(20, 5, 1000);
    let lines: Vec<String> = (0..50)
        .map(|i| {
            if i % 10 == 3 {
                format!("x needle {i}")
            } else {
                i.to_string()
            }
        })
        .collect();
    t.write(lines.join("\r\n").as_bytes());
    let found = t.search("needle", SearchScope::All);
    let rows: Vec<u64> = found.iter().map(|m| m.start.1).collect();
    assert_eq!(rows, vec![43, 33, 23, 13, 3]);
    assert_eq!(found[0].start, (2, 43));
    assert_eq!(found[0].end, (7, 43));
}

#[test]
fn search_viewport_only_returns_visible_matches() {
    let (mut t, _) = term_with_scrollback(20, 5, 1000);
    let lines: Vec<String> = (0..50).map(|i| format!("needle {i}")).collect();
    t.write(lines.join("\r\n").as_bytes());
    let found = t.search("needle", SearchScope::Viewport);
    // ページ単位で集めるので画面の外の一致も混ざりうるが、見えている行の一致は必ず入る
    for row in 45..50 {
        assert!(found.iter().any(|m| m.start.1 == row), "{row}");
    }
}

#[test]
fn search_follows_new_needle_and_output() {
    let (mut t, _) = term(20, 5);
    t.write(b"foo bar");
    assert_eq!(t.search("foo", SearchScope::All).len(), 1);
    assert_eq!(t.search("baz", SearchScope::All).len(), 0);
    t.write(b"\r\nbaz");
    assert_eq!(t.search("baz", SearchScope::All).len(), 1);
    assert!(t.search("", SearchScope::All).is_empty());
}

fn kitty_apc(params: &str, payload: &[u8]) -> Vec<u8> {
    use base64::Engine;
    let data = base64::engine::general_purpose::STANDARD.encode(payload);
    format!("\x1b_G{params};{data}\x1b\\").into_bytes()
}

#[test]
fn kitty_rgb_image_is_placed_at_cursor() {
    let (mut t, _) = term(20, 5);
    t.resize(
        20,
        5,
        CellSize {
            width: 10,
            height: 20,
        },
    )
    .unwrap();
    t.write(b"\r\n ab");
    // 2x1の赤と緑
    t.write(&kitty_apc(
        "a=T,f=24,s=2,v=1,i=7,q=2",
        &[255, 0, 0, 0, 255, 0],
    ));
    let (placements, images) = t.kitty_graphics(&|_| false);
    assert_eq!(placements.len(), 1);
    let p = &placements[0];
    assert_eq!((p.col, p.row), (3, 1));
    assert_eq!((p.width, p.height), (2, 1));
    assert_eq!(images.len(), 1);
    assert_eq!(images[0].key, p.image);
    assert_eq!(images[0].rgba, vec![255, 0, 0, 255, 0, 255, 0, 255]);
    // 呼び出し側が持っている画像は読み直さない
    let (_, again) = t.kitty_graphics(&|k| k == p.image);
    assert!(again.is_empty());
}

#[test]
fn kitty_png_image_is_decoded() {
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, 1, 1);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().unwrap();
        w.write_image_data(&[1, 2, 3]).unwrap();
    }
    let (mut t, _) = term(20, 5);
    t.resize(
        20,
        5,
        CellSize {
            width: 10,
            height: 20,
        },
    )
    .unwrap();
    t.write(&kitty_apc("a=T,f=100,i=9,q=2", &png_bytes));
    let (placements, images) = t.kitty_graphics(&|_| false);
    assert_eq!(placements.len(), 1);
    assert_eq!(images[0].rgba, vec![1, 2, 3, 255]);
}

#[test]
fn terminal_without_images_reports_none() {
    let (mut t, _) = term(20, 5);
    t.write(b"hello");
    let (placements, images) = t.kitty_graphics(&|_| false);
    assert!(placements.is_empty() && images.is_empty());
}

#[test]
fn png_decoder_expands_to_rgba() {
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, 1, 1);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().unwrap();
        w.write_image_data(&[1, 2, 3]).unwrap();
    }
    assert_eq!(
        kitty::decode_png_rgba(&png_bytes),
        Some((1, 1, vec![1, 2, 3, 255]))
    );
}

fn rgb(r: u8, g: u8, b: u8) -> Rgb {
    Rgb { r, g, b }
}

fn theme(red: Rgb) -> DefaultColors {
    let mut ansi = [rgb(0, 0, 0); 16];
    ansi[1] = red;
    DefaultColors::new(
        rgb(200, 200, 200),
        rgb(10, 20, 30),
        Some(rgb(1, 1, 1)),
        &ansi,
    )
}

#[test]
fn default_colors_set_frame_colors_and_palette() {
    let (mut t, _) = term(20, 3);
    t.set_default_colors(&theme(rgb(250, 0, 0)));
    t.write(b"\x1b[31mR\x1b[38;5;196mX");
    let frame = t.frame();
    assert_eq!(frame.foreground, rgb(200, 200, 200));
    assert_eq!(frame.background, rgb(10, 20, 30));
    assert_eq!(frame.cursor_color, Some(rgb(1, 1, 1)));
    assert_eq!(frame.lines[0].cells[0].fg, Some(rgb(250, 0, 0)));
    // 16番以降はxtermの色
    assert_eq!(frame.lines[0].cells[1].fg, Some(rgb(0xff, 0, 0)));
}

/// 設定のホットリロードで色を変えたら、出力済みの文字も新しい色で読み直す
#[test]
fn changing_default_colors_recolors_existing_text() {
    let (mut t, _) = term(20, 3);
    t.set_default_colors(&theme(rgb(250, 0, 0)));
    t.write(b"\x1b[31mR");
    let _ = t.frame();
    t.set_default_colors(&theme(rgb(100, 0, 0)));
    let frame = t.frame();
    assert_eq!(frame.lines[0].cells[0].fg, Some(rgb(100, 0, 0)));
}

/// プログラムがOSC 11で変えた背景色は、テーマを設定し直しても残る
#[test]
fn osc_overrides_survive_default_colors() {
    let (mut t, _) = term(20, 3);
    t.set_default_colors(&theme(rgb(250, 0, 0)));
    t.write(b"\x1b]11;#010203\x07");
    t.set_default_colors(&theme(rgb(100, 0, 0)));
    assert_eq!(t.frame().background, rgb(1, 2, 3));
}

#[test]
fn parse_hex_reads_long_and_short_forms() {
    assert_eq!(parse_hex("#1e1e2e"), Some(rgb(0x1e, 0x1e, 0x2e)));
    assert_eq!(parse_hex("#fff"), Some(rgb(255, 255, 255)));
    assert_eq!(parse_hex("#1e1e2e80"), Some(rgb(0x1e, 0x1e, 0x2e)));
    assert_eq!(parse_hex("red"), None);
    assert_eq!(parse_hex("#12345"), None);
}

#[test]
fn xterm_palette_cube_and_grays() {
    let p = xterm_palette();
    assert_eq!(p[16], rgb(0, 0, 0));
    assert_eq!(p[231], rgb(255, 255, 255));
    assert_eq!(p[232], rgb(8, 8, 8));
    assert_eq!(p[255], rgb(238, 238, 238));
}

#[test]
fn snapshot_restores_screen_scrollback_and_size() {
    let (mut t, _) = term(20, 3);
    t.track_continuation();
    for i in 0..10 {
        t.write(format!("line {i}\r\n").as_bytes());
    }
    t.write(b"\x1b[1;31mred");
    let snap = t.snapshot().unwrap();

    let mut r = Terminal::restore(&snap, 10_000, |_| {}).unwrap();
    assert_eq!(r.size(), (20, 3));
    assert_eq!(r.text(), t.text());
    assert_eq!(r.history().total, t.history().total);
    assert_eq!(r.cursor_position(), t.cursor_position());
    assert_eq!(line_string(&mut r, 2), line_string(&mut t, 2));
}

#[test]
fn snapshot_carries_an_unfinished_sequence() {
    let (mut t, _) = term(20, 3);
    t.track_continuation();
    // OSC 2（タイトル）の途中で書き出す
    t.write(b"\x1b]2;hal");
    let snap = t.snapshot().unwrap();

    let mut r = Terminal::restore(&snap, 10_000, |_| {}).unwrap();
    r.write(b"f\x07ok");
    assert_eq!(r.title(), "half");
    assert_eq!(line_string(&mut r, 0), "ok");
}

#[test]
fn restore_rejects_broken_bytes() {
    assert!(Terminal::restore(b"not a snapshot", 10_000, |_| {}).is_err());
}

#[test]
fn capture_takes_the_screen_the_last_lines_or_everything() {
    let (mut t, _) = term(20, 3);
    for i in 0..6 {
        t.write(format!("line {i}\r\n").as_bytes());
    }
    t.write(b"end");
    assert_eq!(t.capture(Capture::Screen), t.text());
    let last = t.capture(Capture::Last(2));
    assert!(last.starts_with("line 5"), "{last}");
    assert!(last.ends_with("end"), "{last}");
    let all = t.capture(Capture::All);
    assert!(all.starts_with("line 0"), "{all}");
    assert!(all.ends_with("end"), "{all}");
}
