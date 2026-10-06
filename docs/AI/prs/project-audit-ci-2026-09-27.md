# 監査の段 0: main の CI を通した (2026-09-27)

方針: [project-audit-fixes-2026-09-26.md](../plan/done/project-audit-fixes-2026-09-26.md) の段 0。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) の CI-1・CI-2 (直したので本文から消した)。

main の CI は 2026-09-13 から通っていなかった。落ちていたのは frontend と audit の 2 ジョブ。

## frontend (CI-1)

`pnpm lint` が OverlayScrollbar.tsx の `react-hooks/set-state-in-effect` (error) 1 件で落ちていた。
lint がジョブの最初の段なので、2026-09-23 から CI では `pnpm test` と `tsc -b` が一度も走っていなかった。

effect の本体で呼んでいた初回の `measure()` を消した。同じ effect が要素を ResizeObserver で監視しており、
ResizeObserver は監視を始めたときに 1 回通知する (レイアウトの後、最初の描画の前)。
要素の大きさが 0 のときに通知が来なくても、`measure()` の結果は初期値と同じ `null` なので、見た目は変わらない。
lint の抑止コメントは使っていない。

確認 (rag-system-dev): `pnpm lint` は error 0 (warning 242、すべて `no-explicit-any`)、`pnpm test` は 866 件通過、`tsc -b` は通過。

## audit (CI-2)

`cargo audit` の脆弱性 5 件は、2 つの経路から入っていた。

| 経路 | 対処 |
| --- | --- |
| rustls 0.23.40 (reqwest の下) | `cargo update -p rustls@0.23.40` で 0.23.45 に (rustls-webpki も 0.103.15 に) |
| ldap3 0.11.5 → rustls 0.21 / rustls-webpki 0.101 / ring 0.16 | ldap3 を 0.12.1 にし、機能を `tls-rustls` から `tls-rustls-ring` に替えた。古い 3 つは依存から消えた |

ldap3 を使うのは WebDAV の Basic 認証 (`api/mod.rs` の authenticate_webdav_uncached) だけ。
呼んでいる `LdapConn::new` / `simple_bind` / `search` / `SearchEntry::construct` は 0.12 でも同じなので、コードは変えていない。
LDAP での実際の bind は確かめていない (dev の既定の LDAP は loopback の平文で、TLS を通らない)。

確認: `cargo audit` は脆弱性 0 (unmaintained・unsound・yanked の警告 8 件は CI を落とさない)。
`cargo check --bins --locked` と `cargo test --lib --locked` (471 件通過) は rag-system-dev で通った。
`apps/backend-rs/.cargo/audit.toml` の除外は増やしていない。
