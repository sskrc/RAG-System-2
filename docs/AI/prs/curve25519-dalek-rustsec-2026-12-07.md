# curve25519-dalek を 5.1.0 へ (RUSTSEC-2026-0620、2026-12-07)

ディスクイメージの束 (prs `preview-format-candidates-s1-2026-12-07.md`) で新しいクレートを `cargo audit` (`apps/backend-rs/.cargo/audit.toml`) にかけたとき、既存の
`curve25519-dalek 5.0.0` に RUSTSEC-2026-0620 (AVX-512 の算術の不具合、5.1.0 で直った) が出た。`jsonwebtoken`・`openidconnect` から `ed25519-dalek 3.0.0` を経て入っている。

- `cargo update -p curve25519-dalek` で 5.1.0 へ (Cargo.lock だけ。semver の範囲の中)。
- `cargo audit` の脆弱性は 0 件になった。残りは unmaintained・unsound の警告 (chrono・users・fuser ほか、前からあるもの) だけ。
- `cargo test -p fs --lib -- auth oidc jwt token`: 76 件が通った。
