# Office を開くと「認証されていないWOPIホストです」と出る (2026-10-27)

> 修正は [collabora-wopi-callback-reset-2026-10-27.md](../../prs/collabora-wopi-callback-reset-2026-10-27.md)。

## 症状

dev (`rag-system-dev`) で Office の文書を開くと、Collabora の枠に「認証されていないWOPIホストです。後ほど再度試して、問題があるような管理者に報告してください。」と出て、文書が開かない。どの文書でも同じ。

## 何が起きているか

coolwsd のログ (`docker logs ragstack-collabora-1`):

```
WOPI::CheckFileInfo returned 0 (Unknown) for URI [http://host.docker.internal:28080/api/wopi/files/<uuid>?access_token=…]
Failed or timed-out CheckFileInfo …
CheckFileInfo failed for […], State::Fail
```

状態コード 0 は、HTTP の応答が来る前に接続が切れたことを表す。coolwsd は CheckFileInfo に失敗すると、理由を問わず「認証されていない WOPI ホスト」と表示する。`aliasgroup1` (`http://host.docker.internal:28080`) と WOPISrc は一致しており、許可ホストの設定は原因ではない。

Collabora のネットワーク名前空間から、アプリのポートへの接続は 0 ms で拒まれる (`nsenter -t <pid> -n curl http://172.17.0.1:28080/…` → `Could not connect to server`)。拒んでいるのは `rag_loopback_guard` の input の規則である。

```
tcp dport { 18401, 28080 } iifname != { "br-*", "docker0", "lo" } reject with tcp reset
```

この規則は、無認証を許す構成 (`RAG_NO_AUTH_ALLOWED=true`、dev がそう) で、アプリのポートを LXD のブリッジから守るために入れた (SD-40、2026-10-10)。Docker のブリッジは `docker0` と `br-<id>` だけという前提で書いていた。

2026-10-13 に、Collabora の出口を絞るため (SE-53)、セットアップが Collabora のネットワークを自分で作り、ブリッジに `rag-office` という名前を付けるようにした。この名前は `br-*` に当たらない。`rag_office_guard` は `rag-office` からアプリのポートへの新しい接続を通すが、nftables では別の表の base chain の reject が最終になるので、`rag_loopback_guard` の規則で RST が返る。

結果として、無認証を許す構成では、10-13 の SE-53 以降に作り直したネットワークで、Collabora の WOPI の呼び戻しがすべて落ちる。サインインが要る構成 (`RAG_NO_AUTH_ALLOWED=false`) では input の規則自体が無いので起きない。

## 試験が見逃した理由

SD-40 の試験はスクリプトの文字列に `"br-*"` が並ぶことだけを見ていて、SE-53 の試験は `rag_office_guard` の表だけを見ていた。2 つの表を合わせて、Collabora のブリッジからアプリのポートへ届くかを確かめる試験が無かった。
