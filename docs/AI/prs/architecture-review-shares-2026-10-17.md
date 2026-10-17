# アルバムの共有を偽の inode でなく ShareNode で表した (段 S16a、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 S16 (AR-31)。

アルバムの共有は、開くと偽の inode を作っていた。番号は `1 << 62` にアルバムの id を足したもので、属性は根 `/` の inode から借りていた。共有の処理は、相手の inode がこの番号の範囲にあるかどうか (`album_share_id`) で 24 か所に分かれていた。偽の inode はファイルを名指さない。そこで、ファイルを要る所は uuid が空かどうかを確かめて断っていた。開くたびに、アルバムの写真の大きさの合計も数えていた。

## 変えたこと

- 共有の記録: `Share` の `inode_id: Option<u64>` と `photo_album_id: Option<i64>` を `target: ShareTarget { Tree(ino), Album(album_id) }` にした。2 つが両方ある記録も、どちらも無い記録も、型の上で作れない。表の CHECK はそのまま残る。
- 開いた共有: `load_public_share` は `(Share, ShareNode)` を返す。`ShareNode` は `Album(Arc<SharedAlbum>)` か `Inode(Arc<Inode>)` である。`SharedAlbum` はアルバムの id・持ち主・題・更新時刻を持つ。方針の `ShareRoot` は `ShareNode` の名で入れた。共有の根だけでなく、根から下へ歩く途中の位置も同じ型で表すためである。
- 共有の中を歩く関数は、すべて `ShareNode` の上で動く: `share_children`、`share_lookup`、`walk_shared_path`、`resolve_shared_path`、`resolve_shared_relative`、`ensure_under_share_root`、`share_relative_path`。アルバムを歩けるのは根の 1 段だけで、そこから先は写真の inode になる。ファイルが要る要求は `into_inode` を通る。行き先がアルバムそのものなら、「Item is a directory」の 400 を返す。
- ZIP のダウンロードのアルバムの経路は、行き先が `ShareNode::Album` であることで選ぶ。前は「アルバムの共有で、行き先が根の番号と同じ」で選んでいた。
- 共有のページの情報 (`build_public_share_info`) は、根の種類ごとに作る。アルバムの大きさ (写真の大きさの合計) を数えるのは、このときだけになった。前は、アルバムの共有への要求のたびに数えていた。
- 写真の範囲 (`ensure_photo_share_asset_context`) と、写真の SSE が閉じる条件 (`photo_share_still_open`) も `load_public_share` の 1 本を通る。アルバムを確かめる処理の写しは消した。

応答の JSON の形は変えていない。

## 確かめたこと

- 試験:
  - アルバムの共有は、アルバムが並べる写真の uuid だけを解決する
  - 写真の中の参照はアルバムから歩く
  - 名前で写真を解決し、見えない写真は解決しない
  - uuid で写真が入っているかを確かめた答えが、一覧と同じになる
  - 共有のページの大きさが写真の合計になる
  - 記録の読み書きで、アルバムの共有がフォルダの共有の一覧に出ない
  全体の試験 1510 件と clippy が通った。
- dev: 写真 3 枚 (動画) のアルバムを共有した。公開の API で次を確かめた。
  - 情報: 題、合計の大きさ 108,168,356 バイト、`is_photo_album`、`file_uuid` が null
  - 一覧: 3 件
  - 名前で開くと 200 (video/x-matroska)
  - アルバムそのもののサムネイルは 400
  - ZIP は `S16 アルバム.zip` で 3 件
  - 消す要求は 403 (読むだけの共有)
  - 「自分の共有」の一覧にアルバムの行
  - アルバムを消すと共有は 404
