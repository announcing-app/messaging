# 進捗

セッションの終わりに更新する。

| 段階 | 状態 | メモ |
|---|---|---|
| M0 土台 | 完了 | PR #1 をマージ済み(2027-01-01)。main を `dev` に取り込み済み |
| M1 パスキーで入る | 進行中 | 実装は完了(パスキーの追加とロケーションの選択まで)。残りは実機チェック 1 と PR |
| M2 招待とメンバー | 未着手 | |
| M3 メッセージ | 未着手 | |
| M4 画像 | 未着手 | |
| M5 ホーム画面アプリと通知 | 未着手 | |
| M6 運用 | 未着手 | |
| M7 仕上げと公開 | 未着手 | |

## 次にやること

1. ユーザー: 実機チェック 1(下の「実機チェックの結果」に手順)。結果を受けて直す。
2. M1 の PR をまとめる。main から PR 用のブランチを切り、main と `dev` の差分(planning/ と prf-test/ を除く)を読みやすい単位に整理して載せる。main に残っている `tests/e2e/support/webauthn.ts` は M1 で不要になったので、この PR で消す。
3. M1 の PR がマージされたら、main を `dev` に取り込む。`dev` の内容が正なので `git merge -s ours origin/main` で履歴だけを取り込み、取り込みの前後でツリーが変わらないことを確かめる(M0 のときと同じ)。
4. M2 に入る。実機チェックを待たずに始めてよい。

## 相談して決まったこと(M1)

2027-01-01 に確認。4 点とも実装のままでよい。decisions.md に反映済み。

1. **「Room を開く」の認証回数。** 基準ドメインではパスキーを選んで Room を特定するだけ(サーバーの検証なし)。移動先に入室証と鍵が残っていなければ、Room 側でもう 1 回認証する(計 2 回)。PRF の値を URL などで渡す方法は採らない。
2. **セットアップ用リンクの期限。** 24 時間。過ぎた Room は誰も使えないまま残り、掃除は M6 の自動削除で扱う。
3. **入室証の上限。** 超えたら、最後に使ったのが最も古いものを無効にする。
4. **パスキーに出るサービス名。** `Messaging` の固定。設定値にするかは M7 で決める。

## ユーザーへの依頼

| 内容 | 状態 |
|---|---|
| PR #1(M0)のマージ | 済(2027-01-01。マージコミットで入れた。以後の PR も同じ方法にする) |
| 実機チェック 1 | 未 |
| ドメインの取得(Cloudflare に置く) | 済(2027-01-01。本番ドメイン `messaging.here`。公開までは検証環境にも使う) |
| この PC で Cloudflare にログインする(`pnpm exec cf auth login`) | 済(2027-01-01) |
| `suzulabo` をリポジトリの管理者にする | 済(2027-01-01) |
| Cloudflare の API トークンを GitHub に登録する | 済(2027-01-01。Claude が作成して登録) |
| `project.inlang/cache/` を Git の管理から外す | 済(2027-01-01) |
| `tests/e2e/support/webauthn.ts` の削除 | 済(2027-01-01) |

### 検証環境の状態

2027-01-01 に準備した。

| 対象 | 状態 |
|---|---|
| ゾーン `messaging.here` | 有効。`*` の AAAA(`100::`、プロキシ有効)を追加済み。頂点のレコードは反映時に自動で作られた |
| D1 `messaging-staging` | 作成済み(場所のヒントは `apac`)。マイグレーション `0001_rooms.sql` を適用済み |
| Worker `messaging-staging` | ローカルから反映済み(`cf build --mode staging` → `scripts/migrate-remote-d1.mjs` → `cf deploy --prebuilt`。直しは要らなかった)。`https://messaging.here` と Room のサブドメインが応答する |
| 通し試験 | `E2E_BASE_ORIGIN=https://messaging.here pnpm e2e` で 31 件通過、1 件は外部環境では対象外 |
| GitHub の環境 `staging` | 作成済み。反映できるブランチは `dev` だけ |
| 反映用の API トークン | 名前は `messaging-staging deploy (GitHub Actions)`。アカウントが所有する。権限は Workers Scripts Write、D1 Write、Account Settings Read(このアカウント)と、Workers Routes Write、Zone Read(このゾーン)。期限なし。値は GitHub にしかない |
| GitHub のシークレット(環境 `staging`) | `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` を登録済み |
| GitHub の変数 | `D1_LOCATION_HINT` は `apac`、`STAGING_BASE_DOMAIN` は `messaging.here`。`STAGING_BASE_DOMAIN` を空にすると反映ジョブが止まる |

- GitHub への書き込みは `GH_TOKEN="$(gh auth token --user suzulabo)"` を前に付け、`--repo announcing-app/messaging` を指定する。
- この PC からも `BASE_DOMAIN=messaging.here pnpm exec cf build --mode staging && BASE_DOMAIN=messaging.here pnpm exec cf deploy --prebuilt` で直接反映できるが、ふだんは CI に任せる。
- この PC の `cf` のログインには、API トークンを作る権限(`account_api_tokens:create`、`user-api-tokens.write`)が付いている。外すときは、ユーザーが `pnpm exec cf auth login --force` で 2 つをオフにして承認し直す。
- ゾーンの頂点をそのまま基準ドメインにしている(Room は `xxxxxxxx.messaging.here`)。サブドメインの下に置くと、無料の証明書がワイルドカードを覆わない。
- 公開までは、検証環境のデータは作り直してよい(decisions.md「ドメイン」)。通し試験を向けるたびに試験用の Room が増えるので、公開の前に消す。
- 乱造対策(M6)が入るまで、ドメインを知っている人は誰でも Room を作れる。ドメインは公開リポジトリの CI のログに出る。
- 同じ Cloudflare アカウントに別のプロジェクトのリソース(ゾーン `announcing.app`、D1 `announcing`、`announcing-notification`)がある。触らない。

## M0 で決まったこと、計画から変わったこと

- **Wrangler を使わない。** Cloudflare の Vite プラグイン 2 系は `wrangler.jsonc` を読まず、設定は `cloudflare.config.ts`、コマンドは `cf`(`cf deploy`、`cf d1 ...`)になった。Workers の試験は `@cloudflare/vitest-plugin`(旧 `vitest-pool-workers`)。
- **環境の切り替えは mode。** `development`(開発)、`test`(Vitest)、`e2e`(通し試験用のビルド)はローカルの設定、`staging` と `production` は `BASE_DOMAIN` の環境変数が必須。Worker と D1 の名前は `messaging-staging` / `messaging`。
- **TypeScript は 6.0。** `@antfu/eslint-config` が使う typescript-eslint が 7 系に未対応のため。
- **Playwright のブラウザは `node_modules` の中に入れる**(`PLAYWRIGHT_BROWSERS_PATH=0`)。プロジェクトの外に置かないため。`pnpm e2e:install` で入る。
- **`cf` の利用統計の送信は、プロジェクトのスクリプトと CI で切ってある**(`CF_SEND_TELEMETRY=false`)。
- **完了条件「ソフト認証器でパスキーの作成と認証がサーバーの検証を通る」の満たし方。** 試験専用の API を Worker に作らない方針にしたので、2 つに分けて確かめた。(1) ブラウザの中でソフト認証器が返した応答を、サーバーの検証コード(`src/worker/webauthn.ts`)にそのまま通す(通し試験)。(2) 同じ検証コードを Workers の実行環境の中で動かす(ワーカー層)。HTTP を通した経路は、M1 で本物の登録 API を作った時点で通る。
- **Room の ID の規則の解釈。** 使う文字は `23456789abcdefghijkmnpqrstuvwxyz` の 32 種。同じ文字の連続(`aa`)と、3 文字以上の昇順・降順の並び(`abc`、`321`)を作り直す。2 文字の並び(`ab`)は許す。
- **Room の Durable Object のスキーマは空のまま。** 移行の仕組み(バージョン管理、失敗時の巻き戻し)だけ入れた。テーブルは M1 で設計する。D1 は `rooms(id, created_at)` だけ。D1 のマイグレーションは push 済みのものを書き換えない。

## M0 で確かめた技術的な前提

| 前提 | 結果 |
|---|---|
| `*.localhost` で `__Host-` の Cookie と Service Worker が動く | 動く。Cookie は Room のサブドメインだけに送られ、別の Room や基準ドメインには送られない。Service Worker も登録できる |
| Workers の実行環境の中で、Durable Object の SQLite、アラーム、WebSocket を試験できる | できる。ハイバネーションをまたぐ送受信、アラームからの配信、時計の差し替えも確認(`tests/worker/platform.test.ts`) |
| Vite の Cloudflare プラグインで、Svelte と Hono と Durable Object が 1 つの Worker で動く | 動く。Worker 側の Vite 環境の名前を `worker` に変える必要があった(Svelte プラグインとの衝突) |
| Service Worker に通知を試験から注入できる | できる(CDP の `ServiceWorker.deliverPushMessage`)。ヘッドレスの Chromium では通知の許可が下りないので、M5 では `showNotification` を差し替えて確かめるか、通常の Chromium を使う |
| Chromium 内蔵の仮想認証器が PRF を返す | 返す。`http://<Room>.app.localhost` で、`app.localhost` を RP ID にした作成と認証が通る |

Cookie と通知の注入は、使い捨てのスクリプトで確かめた(リポジトリには入れていない)。M1 と M5 で本物の試験になる。

## M1 で決まったこと

- **作成の流れ。** 基準ドメインで Room 名を入れると、サーバーが Room の ID と 1 回限りのセットアップ用トークンを返し、`https://<Room>/#setup=<トークン>` へ移る。トークンは URL の `#` 以降にあるのでサーバーのログに残らない。サーバーにはハッシュだけを置く。最初のパスキーの登録が済むと消費され、画面の URL からも消す。期限は 24 時間。
- **パスキーの中の ID(ユーザーハンドル)。** `<Room の ID>.<ユーザー ID>` の文字列。ユーザー ID は乱数 16 バイト。作成者のユーザー ID は Room 作成時に決めるので、登録をやり直しても同じ保存先なら置き換わる。
- **鍵。** PRF の入力は固定の文字列。PRF の出力 → HKDF-SHA-256 → AES-256-GCM の鍵でマスター鍵(乱数 32 バイト)を包む。Room の ID、ユーザー ID、鍵のバージョンを一緒に固定する。サーバーに置くのは包んだ結果(80 文字)だけ。ブラウザでは取り出し不可の鍵として IndexedDB に置く。**この形式は、検証環境か本番でパスキーが 1 つでも作られたら変えられない**(変えるときは新しいバージョンを並べる)。`tests/unit/master-key.test.ts` が形式を固定している。
- **PRF の値をサーバーに送らない。** ブラウザ標準の `credential.toJSON()` は PRF の出力を含むので使わず、送る項目を手で組み立てている。通し試験で、送信する項目の一覧を確かめている。
- **作成時に PRF が返らない保存先。** 作成の直後に自動でもう一度認証する。それが閉じられたら「確認する」ボタンを出して、2 回目だけやり直せる。
- **PRF に対応しない保存先。** パスキーの作成後にしか判定できないので、作成されたパスキーはサーバーに登録せず、別の保存先でやり直すよう案内する。保存先に残ったパスキーは、対応している環境では消すよう合図を送る(`signalUnknownCredential`)。やり直すと、同じ保存先なら置き換わる。
- **入室証。** Cookie 名は `__Host-pass`(`HttpOnly`、`Secure`、`SameSite=Strict`、400 日)。1 時間以上あけて使われると、最終利用日時と Cookie の期限を更新する。400 日使われなければ無効。認証し直すと、そのブラウザの古い入室証は新しいものに置き換わる。端末の種類は User-Agent から `ios/safari` のように大まかに記録する。
- **入り直し。** 入室証だけ、鍵だけ、両方、のどれがなくても、同じ 1 回の認証で両方を取り直す。入室証が残っているときは、その人のパスキーだけを候補に出す。残っていないときは候補を絞れないので、別の Room のパスキーを選ばれることがある。その場合はサーバーに送らず、「別の Room のパスキーです」と、その Room へのリンクを出す。
- **認証のチャレンジ。** Room ごとの鍵で署名して発行し、サーバーには「使い終わったもの」だけを期限(10 分)まで記録する。発行しただけでは何も保存しないので、誰かが大量に発行しても、ほかの人の入室を妨げられない。
- **接続元の確認。** 状態を変えるリクエストは、`Origin` がその Room 自身でなければ拒否する(decisions.md「設計時に詰める点」の 2 つ目。`__Host-` の Cookie も済み)。
- **存在しないサブドメイン。** D1 の台帳にない Room では Durable Object を呼ばない(でたらめなサブドメインへのアクセスで保存領域が作られないように)。
- **Room 名。** 1〜40 文字。前後の空白を除き、制御文字は拒否する。入室していない人には返さない(セットアップ用トークンを持つ人を除く)。
- **乱造対策は入れていない。** 計画どおり M6 で入れる。それまで検証環境の Room 作成は誰でもできる。
- **パスキーの追加。** 入室後の「設定」から行う。(1) 登録済みのパスキーで認証し直し、包まれたマスター鍵を受け取ってブラウザの中でほどく。(2) その端末でパスキーを作る(登録済みのものは除外リストに入れるので、同じ保存先には作れず「既にあります」と出る)。(3) マスター鍵を新しいパスキーで包み直して登録する。ブラウザに保存してあるマスター鍵は取り出し不可なので、(1) の認証は省けない。生のマスター鍵はこの操作の間だけメモリにあり、終わったら消す。
- **系統の違う端末での流れ。** まず QR コードでスマホのパスキーを使って入り、設定からその端末のパスキーを追加する。追加のときもう一度スマホで確認するので、QR コードを読むのは計 2 回。入った直後に続けて追加する近道は作っていない(必要なら後で足す)。
- **追加を許す条件。** サーバーは「10 分以内にパスキーで認証して発行した入室証」からの追加だけを受ける。認証するたびに入室証を発行し直すので、入室証の発行時刻で判定できる。1 人 5 個まで。追加用のチャレンジは、セットアップ用や入室用とは別の種類にしてある。
- **ロケーション。** 作成フォームで 9 地域(アジア太平洋、オセアニア、北アメリカの西部と東部、南アメリカ、ヨーロッパの西部と東部、中東、アフリカ)から選ぶ。初期値は接続元の地域から提案し、わからなければアジア太平洋。Durable Object の最初の呼び出しにヒントとして渡し、D1 の台帳(`rooms.location`)に記録する。画面には「希望であって保証ではない」「あとから変更できない」と書いた。これより前に作った Room の `location` は空。

## M2 への申し送り

- 管理画面など「直前にパスキーで認証していること」を求める操作は、パスキーの追加と同じ判定(`#recentlyAuthenticated`、10 分)を使う。画面側は、入り直しと同じ認証(`/api/room/auth/*`)を先に行えばよい。
- 通し試験で、別の端末のパスキーを QR コード経由で使う状況は `device({ hybrid: [phone.authenticator] })` で作れる。
- Room のデータは `src/worker/room/schema.ts` の最初のマイグレーションにある(`room`、`users`、`passkeys`、`passes`、`used_challenges`)。検証環境に反映した後は、書き換えずに追加する。
- Room の処理は `src/worker/room/index.ts`。HTTP(Cookie、接続元、入力の検査)は `src/worker/index.ts` が受け、Durable Object を RPC で呼ぶ。
- 試験の道具: 通し試験は `tests/e2e/support/flows.ts` の `openRoom()` で「Room を作って入った状態」を作れる。ワーカー層は `tests/worker/support/client.ts` の `Browser`(Cookie を持つ呼び出し役)と `openRoom()` / `enter()`。
- ソフト認証器に、操作の記録(`operations`)と、作成か認証の片方だけを失敗させる指定(`failNext(name, 'get')`)を足した。
- パスキーが無効になったとき(停止、再招待)に保存先から消す合図は、M2 で無効化を作るときに入れる。
- `tests/worker/fixtures/probe.ts`(試験用の Durable Object)は、Room が自分でアラームと WebSocket を使うようになったら不要。
- ワーカー層の試験は、ファイル単位でストレージが分かれる。テストごとではない。

## 実機チェックの結果

設計前の試験の結果は decisions.md の「実機で確かめた結果」にある。

### 実機チェック 1(M1。2027-01-01 に手順を用意、結果待ち)

場所は `https://messaging.here`。違う結果になったら、端末、OS のバージョン、ブラウザ、パスキーの保存先、画面の文言を控える。

iPhone(Safari、保存先は iCloud キーチェーン)

1. Safari で `https://messaging.here` を開く → 「Room を作る」と「Room を開く」が出る。
2. Room 名に「実機 iPhone」と入れて「Room を作る」→ アドレスが `xxxxxxxx.messaging.here` に変わり、「パスキーを作る」の画面になる。
3. 「パスキーを作る」を押し、iCloud キーチェーン(パスワード)に保存する → Face ID は 1 回で、「入室しました。」と「あなたはこの Room の管理者です。」が出る。
4. ページを再読み込みする → 何も聞かれず、同じ画面が出る。
5. 新しいタブで `https://messaging.here` を開き、「パスキーで開く」で「実機 iPhone」を選ぶ → Room に移動し、2 回目の認証なしで入室後の画面が出る。
6. Room のページで共有 →「ホーム画面に追加」(「Web アプリとして開く」が出たらオン)。ホーム画面のアイコンから開く → 「パスキーで続ける」が出て、Face ID 1 回で入れる。アドレスバーのある Safari で開いた場合は、そのことだけ控えて 7 は飛ばす。
7. ホーム画面アプリを閉じて開き直す → 何も聞かれずに入れる。

Galaxy(Chrome)

8. Chrome で `https://messaging.here` を開き、Room 名「実機 Galaxy」で作成 →「パスキーを作る」→ 保存先は Google パスワードマネージャー → 認証 1 回で入室後の画面が出る。
9. もう一度 `https://messaging.here` を開き、Room 名「実機 Samsung」で作成 →「パスキーを作る」→ 保存先に Samsung Pass を選ぶ → 認証が続けて 2 回出て、入室後の画面が出る。2 回目を閉じてしまったら「確認する」が出る。
10. シークレットタブで `https://messaging.here` を開き、「パスキーで開く」で「実機 Galaxy」を選ぶ → Room に移動して「パスキーで続ける」が出る。押して認証すると入れる(認証は計 2 回)。

Windows(Edge)

11. Edge で `https://messaging.here` を開き、Room 名「実機 Windows」で作成 →「パスキーを作る」→ 保存先は Microsoft パスワードマネージャー(出なければ Windows Hello)→ 入室後の画面が出る。
12. InPrivate ウィンドウで、11 の Room のアドレスを開く →「パスキーで続ける」→ 認証 1 回で入れる。

系統の違う端末(Windows の Edge から、iPhone のパスキーを使う。QR コード経由はこれまで未確認)

13. Edge で、2 で作った Room(実機 iPhone)のアドレスを開く →「パスキーで続ける」→ 「iPhone、iPad、または Android デバイス」を選び、出た QR コードを iPhone のカメラで読んで Face ID → Edge に入室後の画面が出る。「Room の暗号鍵を取り出せませんでした」と出た場合は、その文言を控えて 14 と 15 は飛ばす。
14. 「設定」→「この端末にパスキーを追加」→ もう一度 QR コードを iPhone で読んで確認 → 続けて出る保存の画面で、Windows 側(Microsoft パスワードマネージャーか Windows Hello)に保存する → 「パスキーを追加しました。」と「登録済みのパスキー: 2 / 5」が出る。
15. InPrivate ウィンドウで同じ Room のアドレスを開く →「パスキーで続ける」→ Windows 側のパスキーを選ぶ → iPhone なしで入れる。

| 日付 | 端末と OS | ブラウザと保存先 | 手順 | 結果 | メモ |
|---|---|---|---|---|---|

## 記録

- 2027-01-01 設計を全員パスキーに改訂。試験ページ(`prf-test/`)で実機の前提を確認。計画を作成。
- 2027-01-01 `dev` ブランチを作成し、planning/ と prf-test/ を push。
- 2027-01-01 M0 の 1 回目。雛形、試験の 3 層(単体 28、ワーカー 21、通し 17)、ソフト認証器、CI、CLAUDE.md とスキルを作成。検証環境への反映は依頼待ち。
- 2027-01-01 M1 の 1 回目。Room の作成、パスキーの登録、鍵の包み、入室証、入り直し、「Room を開く」を実装。試験は単体 51、ワーカー 46、通し 32。
- 2027-01-01 PR #1 がマージされ、main を `dev` に取り込んだ。M0 は完了。
- 2027-01-01 M0 の PR #1 を作成。M1 の残り(パスキーの追加、ロケーションの選択)を実装。試験は単体 58、ワーカー 55、通し 39。実機チェック 1 の手順を用意。
- 2027-01-01 本番ドメイン `messaging.here` を取得。公開までは検証環境にも使うと決定。検証環境を準備し、ローカルから反映して通し試験を通した。反映用の API トークンを作って GitHub に登録し、CI からの自動反映を有効にした。
