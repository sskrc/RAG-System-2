# RAG の dense スコアの分布を測る (rag-score-threshold-2026-10-13.md)。
# Qdrant と埋め込みサーバーに問い合わせるだけで、何も書かない。本文は出力せず、数字だけを出す。
# 使い方 (dev): lxc exec rag-system-dev -- python3 -I - < scripts/rag-score-distribution.py
import json, urllib.request, random, collections, statistics, time
random.seed(7)
Q = "http://127.0.0.1:6333/collections/rag_units_v3/points"
def post(u, b, t=120):
    r = urllib.request.Request(u, json.dumps(b).encode(), {"content-type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=t))
def embed(texts):
    out = []
    for i in range(0, len(texts), 8):
        e = post("http://127.0.0.1:6900/v1/embeddings", {"input": texts[i:i+8], "model": "x", "embd_normalize": 2})
        out += [d["embedding"] for d in sorted(e["data"], key=lambda d: d["index"])]
        time.sleep(0.05)
    return out
def search(vec, k=20):
    r = post(Q + "/query", {"query": vec, "limit": k, "with_payload": ["uuid", "unit_type", "unit_index", "search_role"]})
    return r["result"]["points"]

# 全点の payload (必要な鍵だけ)
pts, off = [], None
while True:
    d = post(Q + "/scroll", {"limit": 500, "offset": off, "with_payload": ["uuid", "unit_type", "unit_index", "search_text", "search_role"], "with_vector": False})["result"]
    pts += d["points"]; off = d.get("next_page_offset")
    if off is None: break
print("points", len(pts), collections.Counter(p["payload"].get("unit_type") for p in pts))
by_file = collections.defaultdict(list)
for p in pts:
    if p["payload"].get("unit_type") == "text_chunk" and len(p["payload"].get("search_text") or "") >= 120:
        by_file[p["payload"]["uuid"]].append(p)
multi = [u for u, v in by_file.items() if len(v) >= 2]
print("text files", len(by_file), "with>=2 chunks", len(multi))

def window(text, n=60):
    text = " ".join(text.split())
    if len(text) <= n: return text
    s = random.randint(len(text)//4, max(len(text)//4, 3*len(text)//4 - n))
    return text[s:s+n]

# 肯定: 同じ文書の別チャンクの一部を問い合わせにする (そのチャンク自身は結果から外す) / 肯定B: 同じチャンクの一部
pos_sib, pos_exact = [], []
for u in random.sample(multi, min(120, len(multi))):
    x = random.choice(by_file[u])
    q = window(x["payload"]["search_text"])
    pos_sib.append((q, u, x["id"]))
for u in random.sample(list(by_file), min(120, len(by_file))):
    x = random.choice(by_file[u])
    pos_exact.append((window(x["payload"]["search_text"], 40), u, x["id"]))

neg = ["今日の東京の天気は？", "チョコレートケーキの作り方", "サッカーのワールドカップで優勝した国", "量子色力学の格子計算", "how to change a flat tire",
       "最新のスマートフォンの価格比較", "富士山の標高", "猫の飼い方", "株価が上がる理由", "江戸時代の将軍の一覧",
       "xqzv kjwp lmnb", "asdf ghjk", "ピアノの練習方法", "海外旅行の持ち物リスト", "marathon training plan for beginners",
       "ワインの選び方", "宇宙の年齢", "ゴルフのスイング", "確定申告の手順", "ラーメンのおいしい店",
       "ジャガイモの育て方", "The capital of Australia", "恐竜が絶滅した原因", "人気のアニメ作品", "ギターのコードの押さえ方",
       "風邪を早く治す方法", "オリンピックの開催地", "犬の散歩の時間", "ビットコインの仕組み", "天ぷらの揚げ方"]


def run(items):
    vecs = embed([i[0] if isinstance(i, tuple) else i for i in items])
    return [search(v, 30) for v in vecs]
res_neg = run(neg); res_exact = run(pos_exact); res_sib = run(pos_sib)
ut = {p["id"]: p["payload"].get("unit_type") for p in pts}
ln = {p["id"]: len(p["payload"].get("search_text") or "") for p in pts}
def pct(xs, ps=(10, 50, 90, 100)):
    xs = sorted(xs); n = len(xs)
    return {p: round(xs[min(n-1, p*n//100)] if p < 100 else xs[-1], 3) for p in ps} if xs else {}
print("NEG hits(top20) by unit_type: count / score pct")
for t in set(ut.values()):
    sc = [h["score"] for r in res_neg for h in r[:20] if ut[h["id"]] == t]
    print(f"  {t:20s} {len(sc):4d}", pct(sc))
print("NEG top1 unit_type", collections.Counter(ut[r[0]["id"]] for r in res_neg))
print("\nEXACT miss/hit vs chunk length")
miss = [ln[pid] for (q,u,pid), r in zip(pos_exact, res_exact) if pid not in [h["id"] for h in r]]
hit = [ln[pid] for (q,u,pid), r in zip(pos_exact, res_exact) if pid in [h["id"] for h in r]]
print(" miss len", pct(miss), len(miss), " hit len", pct(hit), len(hit))
# 肯定A の 'rel' に当たったチャンクの unit_type は text_chunk のみ。相対 cutoff の評価: top1 - delta
print("\n相対 cutoff (top1 から delta 以内): 肯定A の同文書の残り率 / 外れの平均件数(top30中) / 負例の平均件数")
for d in [0.02, 0.04, 0.06, 0.08, 0.10]:
    keep = []; irr = []; nn = []
    for (q,u,pid), r in zip(pos_sib, res_sib):
        r = [h for h in r if h["id"] != pid]
        if not r: continue
        top = r[0]["score"]; kept = [h for h in r if h["score"] >= top - d]
        keep.append(any(h["payload"]["uuid"] == u for h in kept)); irr.append(sum(1 for h in kept if h["payload"]["uuid"] != u))
    for r in res_neg:
        nn.append(sum(1 for h in r if h["score"] >= r[0]["score"] - d))
    print(f" {d:.2f}  keep {sum(keep)/len(keep):4.0%}  irrelevant {statistics.mean(irr):5.1f}  neg {statistics.mean(nn):5.1f}")
# 複合: 絶対 floor 0.5 かつ top1 - 0.08
print("\n複合 (score>=floor かつ top1-0.08 以内)")
for floor in [0.45, 0.50, 0.55]:
    keep = []; irr = []; nn = []; negany = []
    for (q,u,pid), r in zip(pos_sib, res_sib):
        r = [h for h in r if h["id"] != pid]; top = r[0]["score"]
        kept = [h for h in r if h["score"] >= floor and h["score"] >= top - 0.08]
        keep.append(any(h["payload"]["uuid"] == u for h in kept)); irr.append(sum(1 for h in kept if h["payload"]["uuid"] != u))
    for r in res_neg:
        k = [h for h in r if h["score"] >= floor and h["score"] >= r[0]["score"] - 0.08]
        nn.append(len(k))
    print(f" floor {floor}  keep {sum(keep)/len(keep):4.0%}  irrelevant {statistics.mean(irr):5.1f}  neg {statistics.mean(nn):5.1f}")
