# dev の LLM (ollama の gemma4:e4b) に、本文を言い換えた質問を書かせ、同じ文書を当たりとして dense スコアの分布を測る (rag-score-threshold-2026-10-13.md)。
# Qdrant と埋め込みサーバー・ollama に問い合わせるだけで、何も書かない。質問も本文も出さず、数字だけを出す。keep_alive 0 で、終わればモデルは VRAM から降りる。
# 使い方 (dev): lxc exec rag-system-dev -- python3 -I - < scripts/rag-score-distribution-llm.py
import json, urllib.request, random, collections, statistics, time, re
random.seed(11)
Q = "http://127.0.0.1:6333/collections/rag_units_v3/points"
def post(u, b, t=300):
    r = urllib.request.Request(u, json.dumps(b).encode(), {"content-type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=t))
def embed(texts):
    out = []
    for i in range(0, len(texts), 8):
        e = post("http://127.0.0.1:6900/v1/embeddings", {"input": texts[i:i+8], "model": "x", "embd_normalize": 2})
        out += [d["embedding"] for d in sorted(e["data"], key=lambda d: d["index"])]
        time.sleep(0.05)
    return out
def search(vec, k=30):
    return post(Q + "/query", {"query": vec, "limit": k, "with_payload": ["uuid", "unit_type"]})["result"]["points"]
pts, off = [], None
while True:
    d = post(Q + "/scroll", {"limit": 500, "offset": off, "with_payload": ["uuid", "unit_type", "search_text"], "with_vector": False})["result"]
    pts += d["points"]; off = d.get("next_page_offset")
    if off is None: break
files_by_type = collections.defaultdict(lambda: collections.defaultdict(list))
for p in pts:
    t = p["payload"].get("unit_type"); tx = p["payload"].get("search_text") or ""
    if t in ("text_chunk", "image_caption", "image_ocr") and len(tx) >= 40:
        files_by_type[t][p["payload"]["uuid"]].append(p)
PROMPT = ("次の資料の一部を読み、この資料を探している利用者が検索欄に打つ短い質問や検索語を 1 つだけ日本語で書いてください。"
          "資料の文をそのまま写さず、言い換えて、固有の語は 1 つまでにしてください。質問だけを出力し、説明や引用符は付けないでください。\n\n資料:\n")
def gen(text):
    r = post("http://127.0.0.1:11434/api/chat", {"model": "gemma4:e4b", "stream": False, "think": False, "keep_alive": 0,
        "options": {"temperature": 0.7, "num_predict": 60}, "messages": [{"role": "user", "content": PROMPT + text[:1200]}]})
    return " ".join(r["message"]["content"].split())[:120]
cases = []  # (type, query, uuid)
for t in ("text_chunk", "image_caption", "image_ocr"):
    us = list(files_by_type[t]); random.shuffle(us)
    for u in us[:35]:
        x = random.choice(files_by_type[t][u])
        try: q = gen(x["payload"]["search_text"])
        except Exception as e: print("gen fail", type(e).__name__); continue
        if len(q) >= 4: cases.append((t, q, u))
    print(t, "queries", sum(1 for c in cases if c[0] == t), "of files", len(us))
vecs = embed([c[1] for c in cases])
res = [search(v) for v in vecs]
def pct(xs, ps=(0, 10, 25, 50, 75, 90, 100)):
    xs = sorted(xs); n = len(xs)
    return {p: round(xs[min(n-1, p*n//100)] if p < 100 else xs[-1], 3) for p in ps} if xs else {}
best = {}; rank = {}
for (t, q, u), r in zip(cases, res):
    rel = [(i, h["score"]) for i, h in enumerate(r) if h["payload"]["uuid"] == u]
    best.setdefault(t, []).append(rel[0][1] if rel else 0.0); rank.setdefault(t, []).append(rel[0][0] + 1 if rel else 99)
    best.setdefault("all", []).append(rel[0][1] if rel else 0.0)
for t in best:
    rk = rank.get(t, [])
    print(f"POS {t:14s} n={len(best[t])} 当たりの最良スコア", pct(best[t]), (f"rank1={sum(1 for x in rk if x==1)} <=5={sum(1 for x in rk if x<=5)} miss={sum(1 for x in rk if x==99)}" if rk else ""))
tops = [r[0]["score"] for r in res]
print("POS 上位1件 (当たりとは限らない)", pct(tops))
irr = [next((h["score"] for h in r if h["payload"]["uuid"] != u), 0) for (t, q, u), r in zip(cases, res)]
print("POS 最初の外れのスコア", pct(irr))
print("\n閾値  当たりを残す(全体)  text  caption  ocr   外れ(上位20中)の平均残り件数")
for th in [0.40, 0.45, 0.48, 0.50, 0.52, 0.55, 0.60]:
    row = {t: sum(1 for s in best[t] if s >= th) / len(best[t]) for t in best}
    irc = statistics.mean(sum(1 for h in r[:20] if h["score"] >= th and h["payload"]["uuid"] != u) for (t, q, u), r in zip(cases, res))
    print(f"{th:.2f}  {row['all']:5.0%}  {row.get('text_chunk',0):5.0%}  {row.get('image_caption',0):5.0%}  {row.get('image_ocr',0):5.0%}   {irc:5.1f}")
