//! The browser with a real Chromium, where the test is given one
//! (`RAG_TEST_CHROMIUM`: a `chrome-headless-shell`): started as this process
//! (the tests are not root), its pages served by a server of the test's own on the
//! loopback, which the test's proxy lets it reach.

use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn chromium() -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os("RAG_TEST_CHROMIUM")?);
    path.exists().then_some(path)
}

const LIMITS: Limits = Limits { idle: Duration::from_secs(600), max_running: 2, memory_mb: 2048 };

/// A server of the test's pages: what each path answers, and how many requests came.
async fn site() -> (String, Arc<AtomicUsize>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let pixels = Arc::new(AtomicUsize::new(0));
    let counted = pixels.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { return };
            let counted = counted.clone();
            tokio::spawn(async move {
                let mut head = vec![0u8; 8192];
                let read = stream.read(&mut head).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&head[..read]).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                if path.starts_with("/file.csv") {
                    let body = "a,b\n1,2\n";
                    let answer = format!("HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename=\"data.csv\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = stream.write_all(answer.as_bytes()).await;
                    return;
                }
                let body = if path.starts_with("/pixel") {
                    counted.fetch_add(1, Ordering::SeqCst);
                    String::new()
                } else if path.starts_with("/next") {
                    "<title>Next</title><p>arrived</p>".to_string()
                } else if path.starts_with("/form") {
                    let query = path.split_once('?').map(|(_, query)| query).unwrap_or_default();
                    format!("<title>Form {query}</title><p>got</p>")
                } else if path.starts_with("/frames") {
                    let other = path.split_once("other=").map(|(_, other)| other.to_string()).unwrap_or_default();
                    let many: String = (0..150).map(|n| format!("<button onclick=\"document.title='b{n}'\">b{n}</button>")).collect();
                    format!(
                        r#"<title>frames</title>
<label><input type="checkbox" id="agree" checked> 同意する</label>
<iframe id="inner" srcdoc="&lt;button onclick=&quot;parent.document.title='from-frame'&quot;&gt;in frame&lt;/button&gt;&lt;p&gt;frame words&lt;/p&gt;"></iframe>
<iframe src="{other}/next"></iframe>
<x-card></x-card>
<script>
customElements.define('x-card', class extends HTMLElement {{ constructor() {{ super(); const root = this.attachShadow({{ mode: 'open' }}); root.innerHTML = '<button id="deep">in shadow</button>'; root.getElementById('deep').onclick = () => {{ document.title = 'from-shadow'; }}; }} }});
</script>
{many}"#
                    )
                } else if path.starts_with("/noisy") {
                    r#"<title>noisy</title><img src="/missing.png"><script>fetch('http://127.0.0.1:1/nowhere').catch(() => {}); console.log('loaded', 42); console.warn('careful'); setTimeout(() => { throw new Error('boom'); }, 10);</script>"#.to_string()
                } else if path.starts_with("/dl") {
                    r#"<title>dl</title><a id="get" href="/file.csv">get the file</a>"#.to_string()
                } else if path.starts_with("/ops") {
                    r#"<title>ops</title>
<input id="field" value="abc">
<select id="pick"><option value="a">Apple</option><option value="b">Banana</option></select>
<button id="menu" onmouseenter="document.title='hovered'">menu</button>
<div id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','card')" style="width:80px;height:40px;background:#ccc">card</div>
<div id="bin" ondragover="event.preventDefault()" ondrop="event.preventDefault(); document.title='dropped:' + event.dataTransfer.getData('text/plain')" style="width:120px;height:60px;margin-top:20px;background:#eee">bin</div>
<script>
document.getElementById('pick').addEventListener('change', (e) => { document.title = 'picked:' + e.target.value; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.title = 'escaped'; });
setTimeout(() => { const late = document.createElement('p'); late.id = 'late'; late.textContent = 'arrived late'; document.body.appendChild(late); }, 1200);
</script>"#
                        .to_string()
                } else if path.starts_with("/shots") {
                    r#"<meta name="viewport" content="width=device-width"><title>shots</title><style>body{margin:0}</style>
<div style="position:absolute;left:0;top:1900px;width:100%;height:300px;background:rgb(0,200,0)"></div>
<button style="position:absolute;left:20px;top:1950px;width:100px;height:40px" onclick="document.title='clicked'">here</button>
<button style="position:fixed;right:0;bottom:0;width:100px;height:100px" onclick="document.title='corner'">corner</button>
<div style="height:3000px"></div>"#
                        .to_string()
                } else if path.starts_with("/width") {
                    "<meta name=\"viewport\" content=\"width=device-width\"><title>w</title><script>document.title = 'w' + innerWidth + (matchMedia('(pointer: coarse)').matches ? 'touch' : '')</script>".to_string()
                } else {
                    r#"<title>Start</title>
<a id="next" href="/next">次へ</a>
<a id="away" href="/next" target="_blank">別窓</a>
<button id="alert" onclick="alert('hello')">alert</button>
<form action="/form"><input name="q" placeholder="search"><button>go</button></form>
<div style="height:3000px"></div>"#
                        .to_string()
                };
                let answer = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = stream.write_all(answer.as_bytes()).await;
            });
        }
    });
    (base, pixels)
}

fn homes() -> PathBuf {
    let base = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("claude-tmp");
    base.join(format!("rag-browser-test-{}", uuid::Uuid::new_v4().simple()))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_is_opened_read_clicked_typed_into_and_previewed_offline() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, pixels) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();

    let page = tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    assert_eq!((page["title"].as_str(), page["timedOut"].as_bool()), (Some("Start"), Some(false)), "{page}");

    let snapshot = tab.snapshot(5000, 50).await.unwrap();
    let elements = snapshot["elements"].as_array().unwrap();
    let next = elements.iter().find(|element| element["text"] == "次へ").expect("the link is listed");
    let input = elements.iter().find(|element| element["placeholder"] == "search").expect("the field is listed");

    let clicked = tab.click(&json!({"ref": next["ref"]})).await.unwrap();
    assert_eq!(clicked["page"]["title"], "Next", "the click navigated and waited for the page: {clicked}");

    tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    tab.snapshot(5000, 50).await.unwrap();
    let typed = tab.type_text(&json!({"ref": input["ref"]}), "日本語 & <x>", true).await.unwrap();
    assert_eq!(typed["submitted"], true);
    assert!(typed["page"]["title"].as_str().unwrap().starts_with("Form q="), "Enter submitted the form: {typed}");

    tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    let moved = tab.scroll("down", 600).await.unwrap();
    assert_eq!(moved["moved"], true, "{moved}");
    // An IME's composition shows in the field as it is typed, and is replaced by what it became;
    // the caret is told where it is.
    tab.click(&json!({"selector": "input[name=q]"})).await.unwrap();
    assert!(tab.caret().await.is_some_and(|caret| caret["h"].as_f64().unwrap_or(0.0) > 0.0), "the caret of the field");
    tab.input(LiveInput::Compose { text: "にほん".to_string(), cursor: None }).await.unwrap();
    let field = |tab: &Arc<Tab>| {
        let tab = tab.clone();
        async move { tab.snapshot(100, 50).await.unwrap()["elements"].as_array().unwrap().iter().find(|element| element["placeholder"] == "search").and_then(|element| element["value"].as_str().map(str::to_string)) }
    };
    assert_eq!(field(&tab).await.as_deref(), Some("にほん"), "the composition shows in the page");
    tab.input(LiveInput::Text { text: "日本".to_string() }).await.unwrap();
    assert_eq!(field(&tab).await.as_deref(), Some("日本"), "the commit replaces it");
    tab.input(LiveInput::Compose { text: "ご".to_string(), cursor: Some(1) }).await.unwrap();
    tab.input(LiveInput::Compose { text: String::new(), cursor: None }).await.unwrap();
    assert_eq!(field(&tab).await.as_deref(), Some("日本"), "an empty composition takes back what it showed");
    tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    assert!(tab.caret().await.is_none(), "no field has the focus");
    let refused = tab.click(&json!({"ref": 999})).await.unwrap_err();
    assert!(matches!(refused, TabError::Refused(_)), "{refused:?}");

    // A dialog is closed, and the model is told what it said.
    tab.snapshot(5000, 50).await.unwrap();
    let alert = tab.click(&json!({"selector": "#alert"})).await.unwrap();
    assert!(alert["page"]["dialog"].as_str().unwrap_or_default().contains("hello"), "{alert}");

    let (png, width, height) = tab.screenshot().await.unwrap();
    assert!(png.starts_with(b"\x89PNG"), "a PNG");
    assert_eq!((width, height), (1280, 800));

    // A preview reaches nothing outside.
    let before = pixels.load(Ordering::SeqCst);
    let ws_base = base.replace("http://", "ws://");
    let shown = tab
        .preview(&format!(
            "<title>Preview</title><img src=\"{base}/pixel\"><script>fetch('{base}/pixel?f'); try {{ new WebSocket('{ws_base}/pixel?ws'); }} catch (e) {{}} window.open('{base}/pixel?open'); setTimeout(() => {{ location.href = '{base}/pixel?nav'; }}, 200);</script><form action=\"{base}/pixel\"><button id=\"f\">x</button></form><script>document.getElementById('f').click()</script>"
        ))
        .await
        .unwrap();
    assert_eq!(shown["title"], "Preview", "{shown}");
    tokio::time::sleep(Duration::from_millis(2000)).await;
    assert_eq!(pixels.load(Ordering::SeqCst), before, "the preview's requests did not get out (an image, fetch, a socket, a new window, a navigation, a form)");
    // The next navigation opens the network again.
    tab.navigate(&format!("{base}/next"), Duration::from_secs(20)).await.unwrap();
    assert_eq!(tab.page()["title"], "Next");

    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn keys_choices_hover_drag_history_and_waiting() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/next"), Duration::from_secs(20)).await.unwrap();
    tab.navigate(&format!("{base}/ops"), Duration::from_secs(20)).await.unwrap();
    // Waiting: what comes late, and what is not coming.
    let came = tab.wait_for(Some("arrived late"), None, false, Duration::from_secs(5)).await.unwrap();
    assert_eq!(came["found"], true, "{came}");
    let never = tab.wait_for(None, Some("#nothing"), false, Duration::from_millis(600)).await.unwrap();
    assert_eq!(never["found"], false);
    let gone = tab.wait_for(None, Some("#nothing"), true, Duration::from_millis(600)).await.unwrap();
    assert_eq!(gone["found"], true, "what is not there is gone at once");
    // A key on the page, and keys in a field.
    tab.press(None, "Escape").await.unwrap();
    assert_eq!(tab.page()["title"], "escaped");
    tab.press(Some(&json!({"selector": "#field"})), "Control+A").await.unwrap();
    tab.press(None, "Backspace").await.unwrap();
    tab.press(None, "x").await.unwrap();
    let field = tab.snapshot(1000, 50).await.unwrap()["elements"].as_array().unwrap().iter().find(|element| element["tag"] == "input").cloned().unwrap();
    assert_eq!(field["value"], "x", "select all, delete, type: {field}");
    // A choice by its label.
    let picked = tab.select(&json!({"selector": "#pick"}), None, Some("Banana")).await.unwrap();
    assert_eq!((picked["value"].as_str(), picked["page"]["title"].as_str()), (Some("b"), Some("picked:b")), "{picked}");
    assert!(matches!(tab.select(&json!({"selector": "#field"}), Some("a"), None).await, Err(TabError::Refused(_))), "only a <select>");
    // The mouse over a menu.
    tab.hover(&json!({"selector": "#menu"})).await.unwrap();
    assert_eq!(tab.fresh_page().await["title"], "hovered");
    // A native drag, dropped.
    let dragged = tab.drag(&json!({"selector": "#card"}), &json!({"selector": "#bin"})).await.unwrap();
    assert_eq!(dragged["page"]["title"], "dropped:card", "{dragged}");
    // Back, forward and again.
    let back = tab.history("back").await.unwrap();
    assert_eq!(back["title"], "Next", "{back}");
    let forward = tab.history("forward").await.unwrap();
    assert_eq!(forward["title"], "ops", "{forward}");
    let again = tab.history("reload").await.unwrap();
    assert_eq!(again["timedOut"], false, "{again}");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn frames_shadow_roots_states_and_reading_on() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let (other, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/frames?other={other}"), Duration::from_secs(20)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let first = tab.snapshot_from(2000, 300, 0, 0).await.unwrap();
    let elements = first["elements"].as_array().unwrap().clone();
    let checkbox = elements.iter().find(|element| element["type"] == "checkbox").expect("the checkbox").clone();
    assert_eq!(checkbox["role"], "checkbox");
    assert_eq!(checkbox["states"], json!(["checked"]), "{checkbox}");
    assert_eq!(checkbox["text"], "同意する", "its label: {checkbox}");
    let framed = elements.iter().find(|element| element["text"] == "in frame").expect("the frame's button").clone();
    assert!(framed.get("frame").is_some(), "{framed}");
    let shadowed = elements.iter().find(|element| element["text"] == "in shadow").expect("the shadow root's button").clone();
    assert_eq!(shadowed["shadow"], true);
    assert!(first["text"].as_str().unwrap().contains("frame words"), "the frame's words");
    assert!(first["foreignFrames"].as_array().unwrap().iter().any(|frame| frame.as_str().unwrap_or_default().starts_with(&other)), "{}", first["foreignFrames"]);
    let total = first["totalElements"].as_u64().unwrap();
    assert!(total > 150 && first["moreElements"].as_u64().unwrap() == 0, "{total}");
    let part = tab.snapshot_from(2000, 40, 0, 0).await.unwrap();
    assert_eq!(part["moreElements"].as_u64().unwrap(), total - 40, "a part of them, and how many are left");
    // Clicks into the frame and into the shadow root.
    let clicked = tab.click(&json!({"ref": framed["ref"]})).await.unwrap();
    assert_eq!(clicked["page"]["title"], "from-frame", "{clicked}");
    let clicked = tab.click(&json!({"ref": shadowed["ref"]})).await.unwrap();
    assert_eq!(clicked["page"]["title"], "from-shadow", "{clicked}");
    // Reading on keeps the numbers: an element of the second part is the one it was.
    let second = tab.snapshot_from(2000, 40, 0, 40).await.unwrap();
    let later = second["elements"].as_array().unwrap()[0].clone();
    assert_eq!(later["ref"].as_u64().unwrap(), 41, "{later}");
    let last = tab.snapshot_from(2000, 200, 0, 40).await.unwrap();
    let b149 = last["elements"].as_array().unwrap().iter().find(|element| element["text"] == "b149").expect("the last button").clone();
    let clicked = tab.click(&json!({"ref": b149["ref"]})).await.unwrap();
    assert_eq!(clicked["page"]["title"], "b149");
    // The words read on from where the last part ended.
    let words = tab.snapshot_from(10, 1, 0, 0).await.unwrap();
    assert_eq!(words["truncated"], true);
    let on = tab.snapshot_from(10, 1, 10, 0).await.unwrap();
    assert_eq!(on["textOffset"], 10);
    assert_ne!(words["text"], on["text"]);
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_console_the_requests_and_a_script_of_the_turn() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/noisy"), Duration::from_secs(20)).await.unwrap();
    // The first call starts the recording; the page loaded again is recorded whole.
    assert_eq!(tab.console(false).await.unwrap()["recording"], false);
    assert_eq!(tab.network(false).await.unwrap()["recording"], true, "one switch for both");
    tab.history("reload").await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let console = tab.console(false).await.unwrap();
    let said = console["messages"].to_string();
    assert!(said.contains("loaded 42") && said.contains("careful") && said.contains("boom"), "{said}");
    let all = tab.network(false).await.unwrap();
    let picture = all["requests"].as_array().unwrap().iter().find(|request| request["url"].as_str().unwrap_or_default().ends_with("/missing.png")).cloned().expect("the picture's request");
    assert_eq!(picture["status"], 200, "{picture}");
    let failed = tab.network(true).await.unwrap();
    let failed = failed["requests"].as_array().unwrap();
    assert!(failed.iter().any(|request| request["url"].as_str().unwrap_or_default().contains("/nowhere") && request.get("failed").is_some()), "the request that failed: {failed:?}");
    assert!(failed.iter().all(|request| request["status"] != 200), "only the failures: {failed:?}");
    // A script's value, and its exception.
    let value = tab.evaluate_expression("document.title + ':' + [1, 2].length").await.unwrap();
    assert_eq!(value, json!({"ok": true, "value": "noisy:2"}));
    let thrown = tab.evaluate_expression("(() => { throw new Error('nope'); })()").await.unwrap();
    assert!(thrown["error"].as_str().unwrap().contains("nope"), "{thrown}");
    assert_eq!(tab.console(true).await.unwrap()["recording"], true);
    assert!(tab.console(false).await.unwrap()["messages"].as_array().unwrap().is_empty(), "cleared");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_is_saved_where_it_can_be_taken() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/dl"), Duration::from_secs(20)).await.unwrap();
    tab.click(&json!({"selector": "#get"})).await.unwrap();
    let began = std::time::Instant::now();
    while tab.downloading() && began.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let taken = tab.take_downloads();
    assert_eq!(taken.len(), 1, "{taken:?}");
    assert_eq!(taken[0].name, "data.csv");
    let tab::DownloadState::Done(path) = &taken[0].state else { panic!("saved: {taken:?}") };
    assert_eq!(std::fs::read_to_string(path).unwrap(), "a,b\n1,2\n");
    assert!(tab.take_downloads().is_empty(), "taken once");
    // An address that is a file: the page stays, and the file is saved.
    let page = tab.navigate(&format!("{base}/file.csv"), Duration::from_secs(20)).await.unwrap();
    assert_eq!(page["download"], true, "{page}");
    let began = std::time::Instant::now();
    while tab.downloading() && began.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(matches!(tab.take_downloads().first().map(|download| &download.state), Some(tab::DownloadState::Done(_))));
    // What nobody took goes with the browser.
    let place = homes.join("1000/downloads");
    assert!(place.exists());
    browsers.stop_all().await;
    assert!(!place.exists(), "the downloads' place goes with the browser");
    let _ = std::fs::remove_dir_all(homes);
}

/// L8 and L9: the picture the model is shown is the page's CSS pixels (held to 1536 on the long
/// side) of what is in view, and a click by its pixels lands there; the whole page and a PDF.
#[tokio::test(flavor = "multi_thread")]
async fn pictures_points_on_them_the_whole_page_and_a_pdf() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.input(LiveInput::Viewport { width: 390, height: 700, dpr: 3.0, mobile: true }).await.unwrap();
    tab.navigate(&format!("{base}/shots"), Duration::from_secs(20)).await.unwrap();
    assert!(tab.click_at(10.0, 10.0).await.is_err(), "no picture to point on yet");
    tab.evaluate_expression("scrollTo(0, 1900)").await.unwrap();
    let (png, width, height) = tab.screenshot_of(true).await.unwrap();
    assert_eq!((width, height), (390, 700), "CSS pixels, not the screen's three");
    let picture = image::load_from_memory(&png).unwrap().to_rgb8();
    assert_eq!(picture.dimensions(), (390, 700));
    assert_eq!(picture.get_pixel(300, 200).0, [0, 200, 0], "what is in view, scrolled");
    let clicked = tab.click_at(70.0, 70.0).await.unwrap();
    assert_eq!(clicked["page"]["title"], "clicked", "{clicked}");
    // A phone's page without a viewport of its own is zoomed out: the picture is the screen's.
    tab.navigate(&format!("{base}/next"), Duration::from_secs(20)).await.unwrap();
    let (png, width, height) = tab.screenshot_of(true).await.unwrap();
    assert_eq!(image::load_from_memory(&png).unwrap().to_rgb8().dimensions(), (width, height));
    assert_eq!((width, height), (390, 700));
    tab.history("back").await.unwrap();
    // A wide screen: the picture is held to 1536 and the point taken back by its scale.
    tab.input(LiveInput::Viewport { width: 2000, height: 1000, dpr: 1.0, mobile: false }).await.unwrap();
    let (png, width, height) = tab.screenshot_of(true).await.unwrap();
    assert_eq!((width, height), (1536, 768));
    assert_eq!(image::load_from_memory(&png).unwrap().to_rgb8().dimensions(), (1536, 768));
    let corner = tab.click_at(1497.0, 729.0).await.unwrap();
    assert_eq!(corner["page"]["title"], "corner", "{corner}");
    assert!(tab.click_at(2000.0, 10.0).await.is_err(), "outside the picture");
    tab.input(LiveInput::Viewport { width: 1200, height: 800, dpr: 1.0, mobile: false }).await.unwrap();
    assert!(tab.click_at(10.0, 10.0).await.is_err(), "laid out anew since the picture");
    // The whole page: down past the view, and no point on it.
    let (png, width, height) = tab.screenshot_full().await.unwrap();
    assert_eq!(width, 1200);
    assert!(height >= 2900, "{height}");
    assert_eq!(image::load_from_memory(&png).unwrap().to_rgb8().dimensions(), (width, height));
    assert!(tab.click_at(10.0, 10.0).await.is_err(), "a picture of the whole page is not pointed on");
    let pdf = tab.pdf().await.unwrap();
    assert!(pdf.starts_with(b"%PDF"), "a PDF");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_page_is_laid_out_for_the_viewers_screen() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.input(LiveInput::Viewport { width: 390, height: 700, dpr: 3.0, mobile: true }).await.unwrap();
    let page = tab.navigate(&format!("{base}/width"), Duration::from_secs(20)).await.unwrap();
    assert_eq!(page["title"], "w390touch", "a phone's width and touch: {page}");
    // The frames of the live view come at the screen's size.
    let (mut frames, _, viewer) = tab.watch().await.unwrap();
    let frame = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(tab::Live::Frame(frame)) = frames.recv().await {
                return frame;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(u16::from_le_bytes([frame[0], frame[1]]), 390, "the frame's CSS width");
    assert_eq!(&frame[4..6], b"\xff\xd8", "a JPEG");
    tab.ack_frame().await;
    // A new size while it is watched: the frames come at it.
    tab.input(LiveInput::Viewport { width: 1000, height: 700, dpr: 1.0, mobile: false }).await.unwrap();
    let resized = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(tab::Live::Frame(frame)) = frames.recv().await {
                tab.ack_frame().await;
                if u16::from_le_bytes([frame[0], frame[1]]) == 1000 {
                    return frame;
                }
            }
        }
    })
    .await
    .expect("a frame at the new width while watched");
    assert_eq!(u16::from_le_bytes([resized[2], resized[3]]), 700);
    drop(viewer);
    tab.input(LiveInput::Viewport { width: 1200, height: 800, dpr: 1.0, mobile: false }).await.unwrap();
    let page = tab.navigate(&format!("{base}/width"), Duration::from_secs(20)).await.unwrap();
    assert_eq!(page["title"], "w1200");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_popup_opens_in_the_page_and_the_session_cookies_outlive_a_stop() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    tab.snapshot(5000, 50).await.unwrap();
    tab.click(&json!({"selector": "#away"})).await.unwrap();
    let arrived = async {
        for _ in 0..50 {
            if tab.page()["title"] == "Next" {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        false
    };
    assert!(arrived.await, "the new window's address opened in the page: {}", tab.page());
    let pages = browsers.browser(1000, LIMITS).await.unwrap().cdp.call(None, "Target.getTargets", json!({})).await.unwrap();
    let count = pages["targetInfos"].as_array().unwrap().iter().filter(|info| info["type"] == "page").count();
    assert_eq!(count, 1, "the window was closed: {pages}");

    // A session cookie, set by the page: kept when the browser stops, given back when it starts.
    let browser = browsers.browser(1000, LIMITS).await.unwrap();
    browser.cdp.call(None, "Storage.setCookies", json!({"cookies": [{"name": "sid", "value": "kept", "domain": "127.0.0.1", "path": "/"}]})).await.unwrap();
    drop(browser);
    browsers.stop(1000).await;
    let browser = browsers.browser(1000, LIMITS).await.unwrap();
    let cookies = browser.cdp.call(None, "Storage.getCookies", json!({})).await.unwrap();
    assert!(cookies["cookies"].as_array().unwrap().iter().any(|cookie| cookie["name"] == "sid" && cookie["value"] == "kept"), "{cookies}");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crashed_page_and_a_killed_browser_come_back() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, _) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/"), Duration::from_secs(20)).await.unwrap();
    tab.crash_for_test().await;
    let crashed = async {
        for _ in 0..50 {
            if tab.is_crashed() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    };
    assert!(crashed.await, "the crash is seen");
    assert_eq!(tab.snapshot(100, 10).await.unwrap_err(), TabError::Crashed);
    let again = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    assert!(!Arc::ptr_eq(&tab, &again), "a new page");
    assert_eq!(again.navigate(&format!("{base}/next"), Duration::from_secs(20)).await.unwrap()["title"], "Next");

    // The browser killed: the next call starts it again, on the same profile (its locks are left behind).
    let browser = browsers.browser(1000, LIMITS).await.unwrap();
    let pid = browser._child.id().unwrap();
    // SAFETY: a signal to the browser's own process.
    unsafe { libc::kill(pid as i32, libc::SIGKILL) };
    tokio::time::timeout(Duration::from_secs(10), browser.cdp.closed().cancelled()).await.unwrap();
    assert_eq!(again.snapshot(100, 10).await.unwrap_err(), TabError::Gone);
    drop(browser);
    let back = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    assert_eq!(back.navigate(&format!("{base}/next"), Duration::from_secs(20)).await.unwrap()["title"], "Next");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_web_proxy_refuses_the_loopback_for_the_machines_browsers() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    // The public web's policy, as the machine's browsers have it.
    let browsers = Browsers::for_tests(program, homes.clone(), false);
    let (base, pixels) = site().await;
    let tab = browsers.tab(1000, "c1", LIMITS).await.unwrap();
    tab.navigate(&format!("{base}/pixel"), Duration::from_secs(20)).await.unwrap();
    tab.preview(&format!("<img src=\"{base}/pixel?img\">")).await.unwrap();
    tab.navigate("about:blank", Duration::from_secs(5)).await.unwrap();
    assert_eq!(pixels.load(Ordering::SeqCst), 0, "no request reached the loopback");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

/// A design's words lifted out for an editable PPTX (design-export-editable-pptx-2026-11-30.md):
/// a box for each block, its runs styled, and the picture taken after has none of them; the
/// turned words stay in the picture and are not lifted, so each word is in one place.
#[tokio::test(flavor = "multi_thread")]
async fn a_designs_words_are_lifted_and_its_picture_is_without_them() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let tab = browsers.tab(1000, "design-export", LIMITS).await.unwrap();
    let design = r#"<!doctype html><html><head><meta charset="utf-8"><style>
        body { margin: 0; background: #888; font-family: sans-serif; }
        section { width: 640px; height: 360px; background: #fff; padding: 40px; box-sizing: border-box; position: relative; }
        h1 { margin: 0; font-size: 40px; color: #111; text-align: center; text-shadow: 0 2px 2px #000; }
        p { width: 300px; font-size: 20px; line-height: 30px; color: #222; }
        .turned { position: absolute; right: 30px; bottom: 30px; transform: rotate(-20deg); color: #f00; font-size: 30px; }
        </style></head><body><section data-design-page><h1>見出し</h1>
        <p>一行目の文は <b>太く</b> 書いた部分を含み、幅を超えて次の行へ折り返します。</p><div class="turned">回</div></section></body></html>"#;
    tab.draw_static(design, 1280).await.unwrap();
    let limits = tab::LiftLimits { boxes: 100, chars: 10_000, runs: 50, run_chars: 1_000 };
    let sheets = tab.lift_words(limits).await.unwrap();
    assert_eq!(sheets.len(), 1);
    let boxes = &sheets[0].boxes;
    assert_eq!(boxes.len(), 2, "the heading and the paragraph, not the turned word: {boxes:?}");
    let (heading, paragraph) = (&boxes[0], &boxes[1]);
    assert_eq!((heading.align.as_str(), heading.wrap, heading.runs[0].text.as_str()), ("ctr", false, "見出し"));
    assert_eq!(heading.runs[0].color, "111111");
    assert!((heading.runs[0].size - 40.0).abs() < 0.01);
    assert!(paragraph.wrap, "more than one line: {paragraph:?}");
    assert_eq!(paragraph.line, Some(30.0));
    assert!((paragraph.area[2] - 300.0).abs() < 1.0, "the paragraph's width: {:?}", paragraph.area);
    let words: Vec<(&str, bool)> = paragraph.runs.iter().map(|run| (run.text.as_str(), run.bold)).collect();
    assert_eq!(words, [("一行目の文は ", false), ("太く", true), (" 書いた部分を含み、幅を超えて次の行へ折り返します。", false)]);
    // The picture after: white, and the turned word's red, but no dark words or shadow.
    let png = tab.shot_of_area(sheets[0].area, 1.0).await.unwrap();
    let picture = image::load_from_memory(&png).unwrap().to_rgb8();
    let dark = picture.pixels().filter(|pixel| pixel.0.iter().all(|value| *value < 160)).count();
    let red = picture.pixels().filter(|pixel| pixel.0[0] > 200 && pixel.0[1] < 80).count();
    assert_eq!(dark, 0, "no lifted word is left in the picture");
    assert!(red > 20, "the turned word is: {red}");
    // A page without sheets is one, the whole document as Tab::sheets has it: past the first
    // screen, though the body is only the screen's height; words cut short stay in the picture.
    let page = r#"<!doctype html><html><head><meta charset="utf-8"><style>
        html, body { height: 100%; } body { font-family: sans-serif; }
        .low { position: absolute; top: 1500px; left: 20px; font-size: 20px; }
        .cut { width: 80px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        </style></head><body><p>上の文</p><p class="cut">とても長いので切れる文です</p><div class="low">下の文</div></body></html>"#;
    tab.draw_static(page, 1280).await.unwrap();
    let whole = tab.sheets().await.unwrap();
    let lifted = tab.lift_words(limits).await.unwrap();
    assert_eq!((whole.len(), lifted.len()), (1, 1));
    assert_eq!(lifted[0].area, whole[0].area, "the same area as the picture's");
    let texts: Vec<&str> = lifted[0].boxes.iter().map(|text| text.runs[0].text.as_str()).collect();
    assert_eq!(texts, ["上の文", "下の文"], "{:?}", lifted[0].boxes);
    assert!(lifted[0].boxes[1].area[1] > 1400.0, "below the first screen: {:?}", lifted[0].boxes[1].area);
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

/// A served page (`Tab::serve`, chat-view-file-as-image-2026-12-01.md): its document, its
/// scripts and its worker's requests are all answered by the server, from a name no network
/// has; another site's request fails and never reaches it; WebGL draws (SwiftShader).
#[tokio::test(flavor = "multi_thread")]
async fn a_served_page_is_answered_by_the_server_alone() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, pixels) = site().await;
    let tab = browsers.tab(1000, "served", LIMITS).await.unwrap();
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = asked.clone();
    let outside = format!("{base}/pixel");
    let answerer: tab::Answerer = Arc::new(move |request: tab::Asked| {
        seen.lock().push(request.url.clone());
        let outside = outside.clone();
        Box::pin(async move {
            let path = request.url.strip_prefix("https://served.invalid").unwrap_or("");
            let (kind, body) = match path {
                "/page" => ("text/html", format!(
                    r#"<title>served</title><canvas id="c" width="64" height="64"></canvas><script src="/app.js"></script><img src="{outside}">"#
                )),
                "/app.js" => ("text/javascript", r#"
                    const gl = document.getElementById('c').getContext('webgl');
                    gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
                    const worker = new Worker('/worker.js');
                    worker.onmessage = (e) => { document.title = 'served:' + e.data + ':' + (gl ? 'gl' : 'nogl'); };
                "#.to_string()),
                "/worker.js" => ("text/javascript", "fetch('/data.txt').then((r) => r.text()).then((t) => postMessage(t));".to_string()),
                "/data.txt" => ("text/plain", "from-the-server".to_string()),
                _ => return tab::Answered::Refused,
            };
            tab::Answered::Response { status: 200, headers: vec![("content-type".to_string(), kind.to_string())], body: bytes::Bytes::from(body) }
        })
    });
    let page = tab.serve("https://served.invalid/page", tab::DEFAULT_VIEWPORT, answerer, Duration::from_secs(20)).await.unwrap();
    assert_eq!(page["timedOut"], false, "{page}");
    let mut title = String::new();
    for _ in 0..40 {
        title = tab.ask_page("() => document.title", &Value::Null).await.unwrap().as_str().unwrap_or_default().to_string();
        if title.starts_with("served:") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert_eq!(title, "served:from-the-server:gl", "the worker's request was answered, WebGL drew");
    assert!(asked.lock().iter().any(|url| url.ends_with("/data.txt")), "{:?}", asked.lock());
    assert_eq!(pixels.load(Ordering::SeqCst), 0, "another site's request never left");
    let red = tab.glance_of_area([8.0, 8.0, 64.0, 64.0], 1.0).await.unwrap();
    let picture = image::load_from_memory(&red).unwrap().to_rgb8();
    let [r, g, b] = picture.get_pixel(32, 32).0;
    assert!(r > 200 && g < 60 && b < 60, "the canvas is drawn: {r},{g},{b}");
    assert!(tab.quiet_for(Duration::from_millis(1)));
    // Left: its requests fail again (a preview), and nothing is asked of the answerer.
    tab.preview("<title>after</title>").await.unwrap();
    let before = asked.lock().len();
    let _ = tab.ask_page("() => fetch('https://served.invalid/data.txt').then(() => 'got', () => 'failed')", &Value::Null).await;
    assert_eq!(asked.lock().len(), before, "no longer served");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}

/// html-external-scripts-2026-12-11.md: a preview that runs as the design area's frame runs a page
/// (`Tab::preview_running`) has its https scripts answered by the server's answerer, and nothing else:
/// a plain http picture, a fetch (the policy has no connect-src) and a navigation (aborted: the
/// preview stays) do not get out; the policy has nothing the browser warns of in the console.
#[tokio::test(flavor = "multi_thread")]
async fn a_running_preview_takes_its_https_loads_from_the_server_and_nothing_else() {
    let Some(program) = chromium() else {
        rag_core::converter::skipped("RAG_TEST_CHROMIUM names no Chromium");
        return;
    };
    let homes = homes();
    let browsers = Browsers::for_tests(program, homes.clone(), true);
    let (base, pixels) = site().await;
    let tab = browsers.tab(1000, "running", LIMITS).await.unwrap();
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = asked.clone();
    let answerer: tab::Answerer = Arc::new(move |request: tab::Asked| {
        seen.lock().push(format!("{} {}", request.kind, request.url));
        Box::pin(async move {
            if !web::may_load(&request) || request.url != "https://cdn.test/lib.js" {
                return tab::Answered::Refused;
            }
            let headers = vec![("content-type".to_string(), "text/javascript".to_string())];
            tab::Answered::Response { status: 200, headers, body: bytes::Bytes::from_static(b"window.fromCdn = 'yes';") }
        })
    });
    let page = tab
        .preview_running(
            &format!(
                "<!doctype html><title>running</title><script src=\"https://cdn.test/lib.js\"></script><script>document.title = 'lib:' + window.fromCdn;</script>\
                 <img src=\"{base}/pixel?img\"><script>fetch('https://cdn.test/data').catch(() => {{}}); fetch('{base}/pixel?f').catch(() => {{}}); setTimeout(() => {{ location.href = 'https://cdn.test/away'; }}, 100);</script>"
            ),
            answerer,
        )
        .await
        .unwrap();
    assert_eq!(page["timedOut"], false, "{page}");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let title = tab.ask_page("() => document.title", &Value::Null).await.unwrap();
    assert_eq!(title, "lib:yes", "the CDN's script ran, and the navigation left the preview in place");
    let asked = asked.lock().clone();
    assert!(asked.contains(&"Script https://cdn.test/lib.js".to_string()), "{asked:?}");
    assert!(!asked.iter().any(|line| line.contains("/data") || line.contains("127.0.0.1")), "the policy stopped the fetches and the http picture: {asked:?}");
    assert_eq!(pixels.load(Ordering::SeqCst), 0, "nothing reached the loopback");
    let console = tab.console(false).await.unwrap().to_string();
    assert!(!console.contains("webrtc") && !console.contains("Unrecognized"), "{console}");
    browsers.stop_all().await;
    let _ = std::fs::remove_dir_all(homes);
}
