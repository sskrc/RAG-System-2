# RAG System

自分のサーバーで動かすファイルサーバーです。
ふつうのファイルサーバーでは、置いたファイルを名前でしか探せません。
このシステムは、置かれたファイルの中身 (文書の本文、画像に写った文字、音声や動画の発話、写真に写っているもの) を読み取ってインデックスし、中身で検索したり、AI チャットで内容を尋ねたりできるようにします。
読み取りに使うモデル (OCR・文字起こし・埋め込み・LLM ほか) は、このシステムでは動かしません。**別のサーバー [AI-Router](https://github.com/sskrc/ai-router) (別のコンテナ。別の機械でもよい) に、URL とアクセストークンだけで頼みます**。AI チャットのターンのループとツールは、このシステムの中で動きます (モデルだけ AI-Router に頼みます)。AI-Router は非公開のリポジトリです。このシステムのセットアップは、GPU の判別も、モデルや推論エンジンの取得も、AI のサービスの起動もしません ([docs/ai-features.md](docs/ai-features.md))。

ファイルそのものは Web UI・WebDAV・SMB から読み書きでき、100 種類を超える形式をブラウザの中で開けます。

## 主な機能

- ファイルサーバー — FUSE の仮想ファイルシステム。Web UI・WebDAV・SMB (任意) から読み書きでき、複数のディスクをストレージプールにまとめてミラーできる
- 多形式プレビュー — 画像 (RAW/PSD 含む)・動画・音声・Office/PDF・3D/CAD・DICOM・ROM (エミュレータ実行)・楽譜・UTAU/Vocaloid 歌声合成など、100 種類以上の形式をブラウザ内で表示 → [docs/frontend-preview.md](docs/frontend-preview.md)
- RAG 検索と AI チャット — 保存したファイルの中身を抽出・チャンク化し、ベクトル化 (埋め込みは AI-Router の BGE-M3) して Qdrant に登録。AI チャットは本体 (`fs`) の中で動き、ファイルのツール (検索・読み書き・確認待ちのカード) を使う。モデルの計算だけを外の AI-Router に頼む → [docs/ai-features.md](docs/ai-features.md) / [docs/AI_Chat.md](docs/AI_Chat.md)
- 写真管理 (Photo Explorer) — 顔検出と人物ごとのまとめ (InsightFace)、言葉で写真を探す検索 (画像埋め込み・キャプション・OCR の融合)、類似・重複写真のグループ、タイムライン、カメラ・撮影地・撮影日での絞り込み
- AI 処理 (AI-Router に頼む) — OCR (日本語対応)、音声・動画の文字起こし、画像キャプション、画像の高解像度化、読み上げ・音の分離・画像と音楽の生成。AI-Router が答える `GET /v1/capabilities` のとおりに、使える機能だけを出す
- 共有・公開 — パスワード・期限付きの共有リンク、書き込みできる共有、共有フォトギャラリー、HTML の Web 公開 → [docs/sharing.md](docs/sharing.md)
- 共同編集 — テキストは Yjs (CRDT) によるリアルタイム共同編集、Office 文書は Collabora Online (WOPI) で編集
- 認証 — Authentik (OIDC + LDAP) によるシングルサインオン。SSSD を通して POSIX ユーザーに対応付ける

## アーキテクチャ概要

```mermaid
graph TB
    subgraph クライアント
        Browser[ブラウザ<br/>React 19 + Vite]
    end

    Caddy[Caddy<br/>リバースプロキシ]

    subgraph アプリケーション
        Backend[backend-rs Rust<br/>FUSE + Axum API + ワーカー群]
        IndexWorker[rag_index_worker<br/>RAG インデックス]
    end

    subgraph サポートサービス Docker
        TaskDB[(SQLite<br/>耐久タスクキュー)]
        Qdrant[(Qdrant<br/>ベクトルDB)]
        Collabora[Collabora Online<br/>Office 編集]
        Authentik[Authentik<br/>認証 OIDC/LDAP]
    end

    subgraph 別のサーバー 別のコンテナ
        AIRouter[AI-Router<br/>モデル・GPU・Web 検索]
    end

    Browser --> Caddy --> Backend
    Backend --> TaskDB
    IndexWorker -->|HTTP claim/ack| Backend
    IndexWorker --> Qdrant
    IndexWorker -->|URL とトークン| AIRouter
    Backend -->|URL とトークン| AIRouter
    Backend --> Collabora
    Backend --> Authentik
```

詳細は [docs/architecture.md](docs/architecture.md) を参照してください。

## リポジトリ構成

```
apps/
  backend-rs/       Rust バックエンド (FUSE 仮想FS + Axum API + 各種ワーカー)
  frontend-web/     React 19 + TypeScript + Vite の Web UI
  mobile-app/       Flutter のモバイルアプリ (写真の同期ほか)
  fm-audio/         FM 音源のエンジンの取り込み (Emscripten の設定・ライセンス表。[docs/fm-audio.md](docs/fm-audio.md))
deploy/             プロキシの経路・CSP の正本 (`proxy-routes.json`・`content-security-policies.env`)
benchmarks/         サンプルメディア (AI のベンチマークは AI-Router とともに無くなり、今は使っていない)
scripts/            native-stack・web-assets の配布、設定表の検査などの補助スクリプト
viewer/             KiCad ビューアの参考実装 (フロントエンドの KiCad パーサの移植元)
logo/               ロゴとモバイルアプリのアイコンの原画
docs/               ドキュメント
async-setup.sh      一括セットアップスクリプト (LXD コンテナに全スタックを構築)。中身は setup/ に分けてある
setup/              セットアップの中身 (共通の部品・ホストの手順・コンテナのインストーラ・dev の手順)
git-update.sh       指定したパスの変更を確かめてからコミットし origin/main へ push する補助スクリプト
```

## セットアップ

Ubuntu ホスト上で、LXD コンテナ内にスタック全体を自動構築します。

```bash
# 開発モード (設定ファイルは rag-dev.toml)
./async-setup.sh --dev

# 本番モード (設定ファイルは rag-deploy.toml)
./async-setup.sh

# 全設定の一覧と説明
./async-setup.sh settings

# 設定だけを当て直す (入れ直さない)
./async-setup.sh apply-config
```

GPU (NVIDIA / AMD / Intel) は自動検出してパススルーされます。
セットアップの詳細・設定項目は [docs/setup.md](docs/setup.md) を参照してください。

## ドキュメント

| ドキュメント | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | システム全体のアーキテクチャ・コンポーネント構成 |
| [docs/setup.md](docs/setup.md) | セットアップスクリプトの動作と設定項目 |
| [docs/backends.md](docs/backends.md) | ストレージバックエンド (ObjectStorage / FileSystem / GoogleDrive) |
| [docs/frontend-preview.md](docs/frontend-preview.md) | フロントエンドでプレビューできるファイル形式と機能 |
| [docs/ai-features.md](docs/ai-features.md) | AI-Router へのつなぎ方、RAG インデックス・写真 AI の呼び手の側 |
| [docs/AI_Chat.md](docs/AI_Chat.md) | AI チャットのうち、このシステムが持つファイルのツールと呼び手の決まり |
| [docs/sharing.md](docs/sharing.md) | 共有リンク・Web 公開・WebDAV・SMB・共同編集 |
| [docs/assets-distribution.md](docs/assets-distribution.md) | git に載せない大きなフロントエンドのランタイムの配布 |
| [docs/AI/](docs/AI/) | AI エージェントとの作業記録 (調査結果・修正方針・修正内容) |

## 技術スタック

| レイヤー | 技術 |
| --- | --- |
| フロントエンド | React 19, TypeScript, Vite, Monaco Editor, Three.js, i18next (日英) |
| バックエンド | Rust (Axum, fuser, yrs, rusqlite), SQLite |
| AI | 持たない。AI-Router (モデル・GPU) を URL とトークンで呼ぶ (別のリポジトリ・別のコンテナ)。チャットのターンの実行は中にある |
| インフラ | LXD, Docker (Qdrant, Collabora, Authentik), Caddy, systemd |

## ライセンス

このリポジトリで書いたコードは [MIT](LICENSE) です。第三者のコードとデータは、それぞれのライセンスに従います。一覧は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)・[apps/fm-audio/THIRD_PARTY_NOTICES.txt](apps/fm-audio/THIRD_PARTY_NOTICES.txt) にあり、`apps/frontend-web/public/libs/` には、それぞれのライセンス文を置いています。`apps/fm-audio/patches/` の上流へのパッチは、当てる先の上流のライセンスに従います。
