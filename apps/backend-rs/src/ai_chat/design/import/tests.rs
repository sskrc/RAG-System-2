//! Decks made in the test (`zip::ZipWriter`), never real ones carried in.

use super::*;
use std::io::{Cursor, Write};

const NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;
const HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const RELS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A text shape: its id, its placeholder (`<p:ph .../>`), its place (EMU), its body's
/// extra (`a:bodyPr`'s inside) and its paragraphs.
fn sp(id: u32, ph: &str, place: Option<(i64, i64, i64, i64)>, body: &str, paragraphs: &str) -> String {
    let xfrm = place.map(|(x, y, cx, cy)| format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>"#)).unwrap_or_default();
    format!(r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="S{id}"/><p:cNvSpPr/><p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:spPr>{xfrm}</p:spPr><p:txBody><a:bodyPr>{body}</a:bodyPr><a:lstStyle/>{paragraphs}</p:txBody></p:sp>"#)
}

fn para(text: &str) -> String {
    format!(r#"<a:p><a:r><a:rPr lang="ja-JP"/><a:t>{text}</a:t></a:r></a:p>"#)
}

fn tree(shapes: &str) -> String {
    format!(r#"<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{shapes}</p:spTree></p:cSld>"#)
}

fn slide(shapes: &str, hidden: bool) -> String {
    let show = if hidden { r#" show="0""# } else { "" };
    format!(r#"{HEAD}<p:sld {NS}{show}>{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#, tree(shapes))
}

const TITLE_PLACE: (i64, i64, i64, i64) = (457200, 274638, 8229600, 1143000);

fn master() -> String {
    let title = sp(2, r#"<p:ph type="title"/>"#, Some(TITLE_PLACE), "", "<a:p><a:endParaRPr/></a:p>");
    let body = sp(3, r#"<p:ph type="body" idx="1"/>"#, Some((457200, 1600200, 8229600, 4525963)), "", "<a:p><a:endParaRPr/></a:p>");
    format!(
        r#"{HEAD}<p:sldMaster {NS}>{}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buChar char="•"/><a:defRPr sz="3200"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr><a:lvl2pPr marL="742950" indent="-285750"><a:buAutoNum type="alphaLcParenR" startAt="3"/><a:defRPr sz="2800"/></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr/></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>"#,
        tree(&(title + &body))
    )
}

fn layout() -> String {
    // The title's place is the layout's; the body says only its index.
    let title = sp(2, r#"<p:ph type="title"/>"#, Some((914400, 457200, 7315200, 914400)), "", "<a:p><a:endParaRPr/></a:p>");
    let body = sp(3, r#"<p:ph idx="1"/>"#, None, "", "<a:p><a:endParaRPr/></a:p>");
    format!(r#"{HEAD}<p:sldLayout {NS}>{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#, tree(&(title + &body)))
}

const THEME: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="C"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="F"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#;

/// A deck of `slides` (each a part's name under `ppt/slides/`, its shapes, whether it is
/// hidden), in that order; the second slide's relationship is written from the root.
fn deck_of(slides: &[(&str, String, bool)]) -> Vec<u8> {
    let mut parts: Vec<(String, String)> = Vec::new();
    let mut types = String::from(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>"#);
    let mut ids = String::new();
    let mut rels = format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELS}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="{RELS}/theme" Target="theme/theme1.xml"/>"#);
    for (index, (name, shapes, hidden)) in slides.iter().enumerate() {
        let target = if index == 1 { format!("/ppt/slides/{name}") } else { format!("slides/{name}") };
        rels.push_str(&format!(r#"<Relationship Id="rIdS{index}" Type="{RELS}/slide" Target="{target}"/>"#));
        ids.push_str(&format!(r#"<p:sldId id="{}" r:id="rIdS{index}"/>"#, 256 + index));
        types.push_str(&format!(r#"<Override PartName="/ppt/slides/{name}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#));
        parts.push((format!("ppt/slides/{name}"), slide(shapes, *hidden)));
        parts.push((format!("ppt/slides/_rels/{name}.rels"), format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#)));
    }
    rels.push_str("</Relationships>");
    types.push_str("</Types>");
    parts.push(("[Content_Types].xml".to_string(), types));
    parts.push(("_rels/.rels".to_string(), format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELS}/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#)));
    parts.push((
        "ppt/presentation.xml".to_string(),
        format!(r#"{HEAD}<p:presentation {NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>"#),
    ));
    parts.push(("ppt/_rels/presentation.xml.rels".to_string(), rels));
    parts.push(("ppt/slideMasters/slideMaster1.xml".to_string(), master()));
    parts.push(("ppt/slideMasters/_rels/slideMaster1.xml.rels".to_string(), format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="{RELS}/theme" Target="../theme/theme1.xml"/></Relationships>"#)));
    parts.push(("ppt/slideLayouts/slideLayout1.xml".to_string(), layout()));
    parts.push(("ppt/slideLayouts/_rels/slideLayout1.xml.rels".to_string(), format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELS}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#)));
    parts.push(("ppt/theme/theme1.xml".to_string(), THEME.to_string()));
    zip_of(&parts)
}

fn zip_of(parts: &[(String, String)]) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in parts {
        writer.start_file(name.as_str(), zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(text.as_bytes()).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

/// A deck whose parts a C library would decompress is refused before it does.
#[test]
fn a_deck_that_is_neither_stored_nor_deflated_is_refused() {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut deck = zip::ZipArchive::new(Cursor::new(deck_of(&[("slide1.xml", first_slide(), false)]))).unwrap();
    for index in 0..deck.len() {
        let mut part = deck.by_index(index).unwrap();
        let name = part.name().unwrap().into_owned();
        let method = if name == "ppt/presentation.xml" { zip::CompressionMethod::Zstd } else { zip::CompressionMethod::Deflated };
        writer.start_file(name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
        std::io::copy(&mut part, &mut writer).unwrap();
    }
    let packed = writer.finish().unwrap().into_inner();
    let error = convert_deck(Cursor::new(packed), "Deck", None).err().expect("refused");
    assert!(error.contains("ppt/presentation.xml"), "{error}");
}

fn converted(deck: &[u8]) -> Converted {
    convert_deck(Cursor::new(deck.to_vec()), "Deck", None).unwrap()
}

/// The first slide of the usual test deck: a title (placed by the layout), a body of two
/// levels (placed by the master), and the words of an ordinary text box.
fn first_slide() -> String {
    let title = sp(2, r#"<p:ph type="title"/>"#, None, "", &para("題 &amp; 名"));
    let body = sp(
        3,
        r#"<p:ph idx="1"/>"#,
        None,
        r#"<a:normAutofit fontScale="50000" lnSpcReduction="20000"/>"#,
        &(para("一つ目") + r#"<a:p><a:pPr lvl="1"/><a:r><a:rPr/><a:t>下の段</a:t></a:r></a:p>"# + r#"<a:p><a:pPr lvl="1"/><a:r><a:rPr/><a:t>次</a:t></a:r></a:p>"#),
    );
    title + &body
}

#[test]
fn the_slides_go_in_the_decks_order_and_a_rooted_target_is_found() {
    // slide10 is the deck's first, slide2 (its relationship written from the root) its second.
    let deck = deck_of(&[("slide10.xml", sp(4, "", Some((0, 0, 952500, 952500)), "", &para("十")), false), ("slide2.xml", sp(4, "", Some((0, 0, 952500, 952500)), "", &para("二")), false)]);
    let made = converted(&deck);
    assert_eq!(made.numbers, [1, 2]);
    let rows: Vec<(usize, &str, &str)> = made.outline.iter().map(|row| (row.slide, row.id.as_str(), row.excerpt.as_str())).collect();
    assert_eq!(rows, [(1, "s1-4", "十"), (2, "s2-4", "二")]);
    assert_eq!(made.total, 2);
    assert!(made.page.contains(r#"<section data-design-page data-design-id="s1" class="slide" style="width:960px;height:720px">"#), "{}", made.page);
    assert!(made.page.contains(r#"<img class="bg" src="chat:{{bg:2}}" alt="">"#));
}

#[test]
fn a_placeholder_takes_its_place_and_style_from_the_layout_and_the_master() {
    let made = converted(&deck_of(&[("slide1.xml", first_slide(), false)]));
    let page = &made.page;
    // The title is where the layout puts it (914400 EMU = 96 px), centred as the master says.
    assert!(page.contains(r#"data-design-id="s1-2" style="left:96px;top:48px;width:768px;height:96px""#), "{page}");
    // The body is where the master puts it.
    assert!(page.contains(r#"data-design-id="s1-3" style="left:48px;top:168px;width:864px;height:475.2px""#), "{page}");
    // The master's 32 pt at PowerPoint's own fontScale (50 %): 21.3 px, the theme's accent darkened.
    assert!(page.contains("font-size:21.3px") && page.contains("color:#376092"), "{page}");
    // The title's font is the theme's major font.
    assert!(page.contains("--f1:'Calibri Light',") || page.contains("'Calibri Light','Hiragino Sans'"), "{page}");
    assert!(page.contains("<p>題 &amp; 名</p>") || page.contains(">題 &amp; 名</p>"), "{page}");
}

#[test]
fn a_mark_hangs_and_is_drawn_by_the_paragraphs_class() {
    let made = converted(&deck_of(&[("slide1.xml", first_slide(), false)]));
    let page = &made.page;
    // The first level's bullet hangs 36 px (342900 EMU) before its words.
    assert!(page.contains(r#"::before{content:"\2022 ";display:inline-block;width:36px;min-width:.6em"#), "{page}");
    // The second level counts from 3 in letters, closed by a parenthesis, the count started by its first paragraph.
    assert!(page.contains(r#"counter-reset:n2 2;counter-increment:n2"#), "{page}");
    assert!(page.contains(r#"content:counter(n2,lower-alpha) "\29 ""#), "{page}");
    // The marks are not words of the paragraphs.
    assert!(!page.contains("•一つ目") && page.contains(">一つ目</p>"), "{page}");
    // PowerPoint's lnSpcReduction (20 %) narrows the lines.
    assert!(page.contains("line-height:0.96"), "{page}");
}

#[test]
fn a_groups_children_are_carried_to_the_slide() {
    // The group doubles its children and puts their (1000, 1000) at (95250, 190500).
    let inner = sp(7, "", Some((1000, 1000, 476250, 95250)), "", &para("中"));
    let group = format!(
        r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="6" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="95250" y="190500"/><a:ext cx="952500" cy="190500"/><a:chOff x="1000" y="1000"/><a:chExt cx="476250" cy="95250"/></a:xfrm></p:grpSpPr>{inner}</p:grpSp>"#
    );
    let made = converted(&deck_of(&[("slide1.xml", group, false)]));
    assert!(made.page.contains(r#"data-design-id="s1-7" style="left:10px;top:20px;width:100px;height:20px""#), "{}", made.page);
}

#[test]
fn ids_said_twice_on_a_slide_stay_apart() {
    let shapes = sp(5, "", Some((0, 0, 952500, 95250)), "", &para("a")) + &sp(5, "", Some((0, 95250, 952500, 95250)), "", &para("b"));
    let made = converted(&deck_of(&[("slide1.xml", shapes, false)]));
    let ids: Vec<&str> = made.outline.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["s1-5", "s1-5-2"]);
}

#[test]
fn a_hidden_slide_is_left_out_and_named() {
    let one = sp(4, "", Some((0, 0, 952500, 952500)), "", &para("見える"));
    let made = converted(&deck_of(&[("slide1.xml", one.clone(), false), ("slide2.xml", sp(4, "", Some((0, 0, 952500, 952500)), "", &para("隠した")), true), ("slide3.xml", one, false)]));
    assert_eq!(made.numbers, [1, 3], "the numbers stay the deck's");
    assert_eq!(made.hidden, [2]);
    assert!(!made.page.contains("隠した") && !made.page.contains(r#"data-design-id="s2""#));
    assert!(made.changed.iter().all(|(part, _)| part != "ppt/slides/slide2.xml"), "a hidden slide is not changed");
}

#[test]
fn only_the_lifted_words_are_emptied_and_what_cannot_be_lifted_stays_whole() {
    let table = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr h="100"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>表の文字</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#;
    let turned = r#"<p:sp><p:nvSpPr><p:cNvPr id="9" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="952500" cy="95250"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>回った</a:t></a:r></a:p></p:txBody></p:sp>"#;
    let field = sp(10, r#"<p:ph type="sldNum" idx="12"/>"#, Some((0, 0, 952500, 95250)), "", r#"<a:p><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p>"#);
    let lifted = sp(4, "", Some((0, 0, 952500, 952500)), "", r#"<a:p><a:r><a:rPr/><a:t xml:space="preserve">抜く &amp; </a:t></a:r><a:r><a:t/></a:r><a:r><a:t>二つ目</a:t></a:r></a:p>"#);
    let shapes = format!("{table}{turned}{field}{lifted}");
    let deck = deck_of(&[("slide1.xml", shapes, false)]);
    let made = converted(&deck);
    assert_eq!(made.outline.len(), 1);
    let left = left_in_pictures(&made.left);
    assert_eq!(left, [("表".to_string(), 1), ("回転した文字".to_string(), 1), ("番号・日付の欄".to_string(), 1)]);
    let original = slide(&format!("{table}{turned}{field}{}", sp(4, "", Some((0, 0, 952500, 952500)), "", r#"<a:p><a:r><a:rPr/><a:t xml:space="preserve">抜く &amp; </a:t></a:r><a:r><a:t/></a:r><a:r><a:t>二つ目</a:t></a:r></a:p>"#)), false);
    let (part, emptied) = &made.changed[0];
    assert_eq!(part, "ppt/slides/slide1.xml");
    let expected = original.replace(r#"<a:t xml:space="preserve">抜く &amp; </a:t>"#, r#"<a:t xml:space="preserve"></a:t>"#).replace("<a:t>二つ目</a:t>", "<a:t></a:t>");
    assert_eq!(emptied, &expected, "every other byte is as it was");
    // The deck written again holds the emptied part, and every other part as it was.
    let mut written = Cursor::new(Vec::new());
    blank::write_deck(Cursor::new(deck.clone()), &mut written, &made.changed).unwrap();
    let mut again = zip::ZipArchive::new(Cursor::new(written.into_inner())).unwrap();
    let mut read = |name: &str| {
        let mut text = String::new();
        std::io::Read::read_to_string(&mut again.by_name(name).unwrap(), &mut text).unwrap();
        text
    };
    assert_eq!(read("ppt/slides/slide1.xml"), expected);
    assert_eq!(read("ppt/slideMasters/slideMaster1.xml"), master());
}

#[test]
fn the_decks_words_cannot_leave_their_place_in_the_page() {
    let shape = sp(4, "", Some((0, 0, 952500, 952500)), "", r#"<a:p><a:r><a:rPr><a:latin typeface="x';}&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;"/></a:rPr><a:t>&lt;script&gt;alert(1)&lt;/script&gt;</a:t></a:r></a:p>"#);
    let made = converted(&deck_of(&[("slide1.xml", shape, false)]));
    assert!(!made.page.contains("<script"), "{}", made.page);
    assert!(made.page.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert!(made.page.contains("'x/stylescriptalert(1)/script','Hiragino Sans'"), "the font's name keeps nothing that ends a rule: {}", made.page);
    assert_eq!(made.page.matches("</style>").count(), 1);
}

#[test]
fn a_part_too_large_or_too_deep_stops_the_reading() {
    let deep = format!("{HEAD}<p:sld {NS}>{}{}</p:sld>", "<a:x>".repeat(100), "</a:x>".repeat(100));
    let mut parts = vec![("ppt/slides/slide1.xml".to_string(), deep)];
    let deck = deck_of(&[("slide1.xml", String::new(), false)]);
    let mut archive = zip::ZipArchive::new(Cursor::new(deck)).unwrap();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).unwrap();
        let name = entry.name().unwrap().into_owned();
        if name != "ppt/slides/slide1.xml" {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut entry, &mut text).unwrap();
            parts.push((name, text));
        }
    }
    let error = convert_deck(Cursor::new(zip_of(&parts)), "Deck", None).err().unwrap();
    assert!(error.contains("入れ子が深すぎます"), "{error}");
    // A part that unpacks past its limit.
    parts[0].1 = format!("{HEAD}<p:sld {NS}>{}</p:sld>", " ".repeat(deck::PART_MAX_BYTES as usize));
    let error = convert_deck(Cursor::new(zip_of(&parts)), "Deck", None).err().unwrap();
    assert!(error.contains("大きすぎます"), "{error}");
}

#[test]
fn a_range_of_slides_is_taken_and_one_past_the_deck_is_refused() {
    let one = sp(4, "", Some((0, 0, 952500, 952500)), "", &para("x"));
    let deck = deck_of(&[("slide1.xml", one.clone(), false), ("slide2.xml", one.clone(), false), ("slide3.xml", one, false)]);
    let made = convert_deck(Cursor::new(deck.clone()), "Deck", Some((2, 3))).unwrap();
    assert_eq!(made.numbers, [2, 3]);
    assert!(convert_deck(Cursor::new(deck), "Deck", Some((5, 6))).err().unwrap().contains("ありません"));
}

/// The whole way, where the machine has soffice and pdftoppm (the app's container, a
/// developer's machine): a slide's picture for each slide, and the lifted words are not in
/// the pictures' PDF.
#[test]
fn a_deck_becomes_a_design_with_a_picture_for_each_slide() {
    if !crate::common::converter::can_start() || ["soffice", "pdftoppm", "pdftotext"].iter().any(|program| which(program).is_none()) {
        return;
    }
    let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "deck").unwrap();
    let path = dir.path().join("deck");
    let lifted = sp(4, "", Some((457200, 2000000, 8229600, 1000000)), "", &para("LIFTEDWORDS"));
    let kept = r#"<p:sp><p:nvSpPr><p:cNvPr id="9" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="5400000"><a:off x="3000000" y="4000000"/><a:ext cx="3000000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"/><a:t>KEPTWORDS</a:t></a:r></a:p></p:txBody></p:sp>"#;
    let deck = deck_of(&[("slide1.xml", first_slide(), false), ("slide2.xml", lifted.clone(), true), ("slide3.xml", format!("{lifted}{kept}"), false)]);
    std::fs::write(&path, &deck).unwrap();
    let imported = import_blocking(&path, "pptx", "Deck", None).unwrap();
    assert_eq!(imported.pictures.iter().map(|picture| picture.slide).collect::<Vec<_>>(), [1, 3]);
    assert_eq!(imported.hidden, [2]);
    for picture in &imported.pictures {
        let decoded = image::load_from_memory(&picture.bytes).unwrap();
        // Twice the slide's 960 × 720.
        assert_eq!((decoded.width(), decoded.height()), (1920, 1440), "{}", picture.mime);
    }
    // The pictures' PDF, read again: the lifted words are not in it, the turned ones are.
    let workspace = Workspace::new().unwrap();
    let file = workspace.create_file("blank.pptx").unwrap();
    let made = converted(&deck);
    blank::write_deck(Cursor::new(deck), std::io::BufWriter::new(file), &made.changed).unwrap();
    let pdf = crate::common::document_pages::convert(&workspace, "blank.pptx", "pdf", "pdf").unwrap();
    let mut command = crate::common::converter::Converter::in_workspace("pdftotext", &workspace);
    command.args([pdf.as_str(), "-"]);
    let words = String::from_utf8_lossy(&command.run_blocking(std::time::Duration::from_secs(60)).unwrap().stdout).to_string();
    assert!(!words.contains("LIFTEDWORDS") && !words.contains("一つ目"), "{words}");
    assert!(words.contains("KEPTWORDS"), "{words}");
}

/// Writes what a real deck becomes, for the measures of the spike (research §2.3, §2.4):
/// `DECK_IMPORT_DUMP=<deck> DECK_IMPORT_OUT=<dir> cargo test ... deck_import_dump -- --ignored`.
#[test]
#[ignore = "a measure by hand, of a deck named by DECK_IMPORT_DUMP"]
fn deck_import_dump() {
    let (Ok(deck), Ok(out)) = (std::env::var("DECK_IMPORT_DUMP"), std::env::var("DECK_IMPORT_OUT")) else { return };
    let out = std::path::Path::new(&out);
    std::fs::create_dir_all(out).unwrap();
    let bytes = std::fs::read(&deck).unwrap();
    let made = converted(&bytes);
    let mut written = std::fs::File::create(out.join("blanked.pptx")).unwrap();
    blank::write_deck(Cursor::new(bytes), &mut written, &made.changed).unwrap();
    let page = made.page.replace("chat:{{bg:", "chat:bg-").replace("}}\"", "\"");
    std::fs::write(out.join("design.html"), &page).unwrap();
    let outline: String = made.outline.iter().map(|row| format!("{}\t{}\t{}\n", row.slide, row.id, row.excerpt)).collect();
    std::fs::write(out.join("outline.txt"), outline).unwrap();
    println!("{{\"blocks\": {}, \"html_bytes\": {}, \"slides\": {}, \"hidden\": {:?}, \"left\": {:?}}}", made.outline.len(), page.len(), made.numbers.len(), made.hidden, left_in_pictures(&made.left));
}

fn which(program: &str) -> Option<std::path::PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(program)).find(|path| path.exists())
}
