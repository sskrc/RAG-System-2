# 設定レジストリ検査の抽出器 (scripts/check-settings-registry.sh から呼ばれる)。
#
#   MODE=helpers : env 名を引数に取るヘルパの名前 (H) を出す (Rust のみ)
#   MODE=extract : 静的に解決できた env 名 (N) / ヘルパ内部の転送 (F) /
#                  解決できなかった呼び出し位置 (U) を出す
#   SRCLANG=rs|py
#
#   -v KNOWN=<既知ヘルパ名ファイル>   -v CONSTS=<定数名<TAB>値 のファイル>
#
# 方針:
#  * ヘルパ関数名を決め打ちにしない。「`名前: &str` を引数に取り、その引数を
#    env::var / 既知ヘルパへ渡している関数またはクロージャ」を実コードから拾い、
#    不動点まで繰り返す (env_path -> env_string のような多段ラップに追随する)。
#  * env 名は第 1 引数とは限らない (get_oidc_param(state, db_key, env_key, msg))。
#    呼び出しの引数リスト全体を括弧の対応で切り出し、その中の
#    「env 名の形をした文字列リテラル」と「env 名の形の値を持つ定数」を拾う。
#  * 名前を組み立てている等で 1 つも拾えなかった呼び出しは U として位置を報告する
#    (黙って捨てない)。

# 引数リストの本文を返す (開き括弧の次から対応する閉じ括弧の手前まで)。
function arglist(ctx, od, cd,   i, c, depth, out, q) {
  depth = 1
  out = ""
  for (i = 1; i <= length(ctx); i++) {
    c = substr(ctx, i, 1)
    if (q != "") {
      out = out c
      if (c == "\\") { out = out substr(ctx, i + 1, 1); i++ }
      else if (c == q) q = ""
      continue
    }
    if (c == "\"" || (SRCLANG == "py" && c == "'")) { q = c; out = out c; continue }
    if (c == od) depth++
    else if (c == cd) { depth--; if (depth == 0) return out }
    out = out c
  }
  return out
}

# 引数リストから env 名を拾う。戻り値は "|" 区切り。
function names_in(args,   rest, tok, out, id) {
  out = ""
  rest = args
  while (match(rest, /"[A-Z][A-Z0-9_]*"/) || (SRCLANG == "py" && match(rest, /'[A-Z][A-Z0-9_]*'/))) {
    tok = substr(rest, RSTART + 1, RLENGTH - 2)
    if (tok ~ /_/ || tok == "HOME" || tok == "PATH" || tok == "TMPDIR" || tok == "USER")
      out = out (out == "" ? "" : "|") tok
    rest = substr(rest, RSTART + RLENGTH)
  }
  rest = args
  while (match(rest, /[A-Z][A-Z0-9_]*/)) {
    id = substr(rest, RSTART, RLENGTH)
    if (id in consts) out = out (out == "" ? "" : "|") consts[id]
    rest = substr(rest, RSTART + RLENGTH)
  }
  return out
}

# i 行目を囲むスコープ名 (関数名 / クロージャの束縛名) と、その &str 引数名を返す。
function enclosing_scope(i,   j, s, t, k, sig, isClosure, rest) {
  scopeParams = ""
  for (j = i; j >= 1 && j >= i - 80; j--) {
    s = lines[j]
    isClosure = 0
    if (match(s, /(^|[^A-Za-z0-9_])let[ \t]+(mut[ \t]+)?[A-Za-z0-9_]+[ \t]*=[ \t]*(move[ \t]+)?\|/)) {
      isClosure = 1
    } else if (!match(s, /(^|[^A-Za-z0-9_])fn[ \t]+[A-Za-z0-9_]+[ \t]*[(<]/)) {
      continue
    }
    t = substr(s, RSTART, RLENGTH)
    if (isClosure) {
      match(t, /let[ \t]+(mut[ \t]+)?[A-Za-z0-9_]+/)
      t = substr(t, RSTART + 3, RLENGTH - 3)
      sub(/^[ \t]*mut[ \t]+/, "", t)
    } else {
      match(t, /fn[ \t]+[A-Za-z0-9_]+/)
      t = substr(t, RSTART + 2, RLENGTH - 2)
    }
    gsub(/[ \t]/, "", t)
    sig = ""
    for (k = j; k <= n && k <= j + 8; k++) {
      sig = sig lines[k]
      if (index(lines[k], "{") > 0) break
    }
    if (sig !~ /[A-Za-z0-9_][ \t]*:[ \t]*(Option<)?&(str|String)/) return ""
    rest = sig
    while (match(rest, /[A-Za-z0-9_]+[ \t]*:[ \t]*(Option<)?&(str|String)/)) {
      k = substr(rest, RSTART, RLENGTH)
      sub(/[ \t]*:.*$/, "", k)
      scopeParams = scopeParams "|" k "|"
      rest = substr(rest, RSTART + RLENGTH)
    }
    return t
  }
  return ""
}

function scanline(i, re, isVar,   s, pos, rest, argpos, ctx, loc, j, args, found, k, m, scope, argid) {
  s = lines[i]
  if (SRCLANG == "rs" && s ~ /^[ \t]*\/\//) return
  if (SRCLANG == "py" && s ~ /^[ \t]*#/) return
  pos = 1
  while (pos <= length(s)) {
    rest = substr(s, pos)
    if (!match(rest, re)) return
    argpos = pos + RSTART - 1 + RLENGTH
    pos = argpos
    ctx = substr(s, argpos)
    for (j = i + 1; j <= n && j <= i + 8; j++) ctx = ctx "\n" lines[j]
    loc = file ":" i
    if (substr(s, argpos - 1, 1) == "[")
      args = arglist(ctx, "[", "]")
    else
      args = arglist(ctx, "(", ")")
    found = names_in(args)
    if (found != "") {
      if (MODE == "extract") {
        m = split(found, k, "|")
        for (j = 1; j <= m; j++) if (k[j] != "") print "N\t" k[j] "\t" loc
      }
      continue
    }
    if (SRCLANG == "py") { if (MODE == "extract") print "U\t" loc; continue }
    argid = ""
    if (match(args, /^[ \t\n]*[a-z_][A-Za-z0-9_]*[ \t\n]*(,|$)/)) {
      argid = substr(args, RSTART, RLENGTH)
      gsub(/[ \t\n,]/, "", argid)
    }
    scope = enclosing_scope(i)
    if (MODE == "helpers") {
      # 直接 env::var(<変数>) を呼ぶスコープはヘルパ。既知ヘルパへの受け渡しは
      # 「自分の &str 引数をそのまま渡している」ときだけヘルパとみなす
      # (呼び出し元まで芋づるに広がるのを防ぐ)。
      if (scope != "" && (isVar || (argid != "" && index(scopeParams, "|" argid "|") > 0)))
        print "H\t" scope
    } else if (scope != "" && (scope in known)) {
      print "F\t" loc
    } else {
      print "U\t" loc
    }
  }
}

# rag-core の settings.rs (core/src/settings.rs) の settings! の行
# (`key: 型 = 既定, env("NAME"), ...`) は、マクロが env を読む。呼び出しの形を
# していないので、行の形で拾う。
function settings_rows(   i, s, name) {
  if (SRCLANG != "rs" || MODE != "extract" || file !~ /core\/src\/settings\.rs$/) return
  for (i = 1; i <= n; i++) {
    s = lines[i]
    if (s !~ /^[ \t]*[a-z_][a-z0-9_]*:[ \t]/ || !match(s, /env\("[A-Z][A-Z0-9_]*"\)/)) continue
    name = substr(s, RSTART + 5, RLENGTH - 7)
    print "N\t" name "\t" file ":" i
  }
}

function flush(   i) {
  settings_rows()
  for (i = 1; i <= n; i++) {
    scanline(i, varRe, 1)
    if (helperRe != "") scanline(i, helperRe, 0)
  }
  delete lines
}

BEGIN {
  if (SRCLANG == "") SRCLANG = "rs"
  if (KNOWN != "") {
    while ((getline l < KNOWN) > 0) if (l != "") known[l] = 1
    close(KNOWN)
  }
  if (CONSTS != "") {
    while ((getline l < CONSTS) > 0) {
      if (l == "") continue
      split(l, kv, "\t")
      consts[kv[1]] = kv[2]
    }
    close(CONSTS)
  }
  alt = ""
  for (h in known) alt = alt (alt == "" ? "" : "|") h
  if (alt != "") helperRe = "(^|[^A-Za-z0-9_])(" alt ")[ \t]*\\("
  if (SRCLANG == "py")
    # os.getenv(...) と、WorkerSettings.read (ai_worker_common.py) の variable.text("NAME") などの読み口。
    varRe = "(^|[^A-Za-z0-9_.])(os\\.(getenv[ \t]*\\(|environ\\.get[ \t]*\\(|environ[ \t]*\\[)|variable\\.(text|whole|flag|paths)[ \t]*\\()"
  else
    varRe = "(^|[^A-Za-z0-9_])env::var(_os)?[ \t]*\\("
  n = 0
}

FNR == 1 && n > 0 { flush() }
FNR == 1 { n = 0; file = FILENAME }
{ lines[++n] = $0 }
END { if (n > 0) flush() }
