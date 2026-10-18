# 写真の人物と顔の API を 1 つのモジュールにした (段 D1、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/done/frontend-structure-followups-2026-10-15.md) の段 D1 (AR-90)。

プレビューの顔の操作 (`usePreviewFaceActions`) は、人物と顔の API を `apiFetch` と自前のエラーの文で呼んでいた。同じ API を写真の画面 (`PersonDetailView`・`PeopleWorkspace`・`usePhotoPeople`・`usePersonGroups`) が `apiClient` で別に呼び、送る中身も呼び手ごとに書いていた (プレビューは、バックエンドが読まない `relation: 'confirmed'` を送っていた)。

## 変えたこと

- **`components/Photos/photoPeopleApi.ts`**: 人物・顔・顔のまとまり・人物のフォルダの経路を呼ぶ唯一のモジュール。人物の一覧・まとまりの 1 ページ・ファイルから写真と顔・人物を作る・名前を変える・統合する・まとまりを人物に・顔を動かす・顔ではない・フォルダの作る・変える・消す・人を入れる・出す。失敗は `ApiError`。
- **送る中身と答えの型はバックエンドのもの**: 要求の構造体 (`CreatePersonRequest`・`PatchPersonRequest`・`AssignClusterRequest`・`FaceMoveRequest`・`MergePersonRequest`・`CreatePersonGroupRequest`・`PatchPersonGroupRequest`・`MovePeopleToPersonGroupRequest`) と `PhotoPersonGroup`・`PhotoFaceCluster`・`FaceClusterPage` も `api.generated.ts` に出した。省ける項目 (`Option`・`#[serde(default)]`) は TS でも省ける。
- 写真の画面とプレビューの呼び出しを、このモジュールに移した。プレビューは、失敗をサーバーの理由 (無ければシートの文) にして出す。
- `FaceCluster`・人物の画面の型 (`PeopleWorkspacePerson`・`PeopleWorkspaceCluster`・`PersonGroup`) は、生成した型から作る (人物の画面が要る項目に絞る)。
- 人物の画面 (`PeopleWorkspace`) に渡していた共有のトークンを外した (人物を作るのは持ち主だけ)。

## 確かめたこと

- tsc・eslint・vitest・clippy・生成の試験が通った。
- 画面の台本 (e2e) の写真の 9 件 (人物を落としてフォルダを作る・名前の入力を保つ・人物のページと Back など) と、プレビューの 6 件が通った。
- 画面の比較 (e2e、ビューア以外の 105 場面) で、前の版との差は 0 だった (C1・D1・D2 をまとめた版で撮った。撮り直しで残った差は、設定の SMB のスクロールバーの表示で、撮るたびに向きが変わる)。
