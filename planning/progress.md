# 進捗

セッションの終わりに更新する。

| 段階 | 状態 | メモ |
|---|---|---|
| M0 土台 | 進行中 | ローカルの完了条件は達成。残りは検証環境への反映(下の依頼 2 件待ち)と PR |
| M1 パスキーで入る | 進行中 | 作成、登録、入り直し、「Room を開く」は通し試験まで通過。残りは下の「次にやること」 |
| M2 招待とメンバー | 未着手 | |
| M3 メッセージ | 未着手 | |
| M4 画像 | 未着手 | |
| M5 ホーム画面アプリと通知 | 未着手 | |
| M6 運用 | 未着手 | |
| M7 仕上げと公開 | 未着手 | |

## 次にやること

1. M1 の残り(次のセッション)。
   - パスキーの追加(系統の違う端末用)。登録済みを除外リストに入れ、1 人 5 個まで。既存のパスキーで認証してマスター鍵を取り出し、新しいパスキーで包み直す。置き場所になる最小の設定画面も要る。
   - Room 作成時のロケーションの選択(Durable Object は最初の呼び出しで場所が決まるので、作成の API に足す)。
2. 検証環境の依頼(下の 2 件)が済んだら、「検証環境の準備の手順」の Claude の分を行い、`dev` に push して反映ジョブを通す。反映の手順(`scripts/migrate-remote-d1.mjs`、`cf deploy`)は実際の環境でまだ動かしていないので、最初の 1 回は失敗を直す前提で見る。ローカルでのビルド(`cf build --mode staging`)と反映のドライラン(`cf deploy --prebuilt --dry-run`)は通っている。
3. 反映が通ったら、M0 の PR をまとめる(main から PR 用のブランチを切る。planning/ と prf-test/ は入れない)。続けて実機チェック 1(`device-check` スキル)。実機チェックは検証環境がないとできない。
4. M1 の残りと実機チェックが済んだら、M1 の PR をまとめる。

## 相談して決まったこと(M1)

2027-01-01 に確認。4 点とも実装のままでよい。decisions.md に反映済み。

1. **「Room を開く」の認証回数。** 基準ドメインではパスキーを選んで Room を特定するだけ(サーバーの検証なし)。移動先に入室証と鍵が残っていなければ、Room 側でもう 1 回認証する(計 2 回)。PRF の値を URL などで渡す方法は採らない。
2. **セットアップ用リンクの期限。** 24 時間。過ぎた Room は誰も使えないまま残り、掃除は M6 の自動削除で扱う。
3. **入室証の上限。** 超えたら、最後に使ったのが最も古いものを無効にする。
4. **パスキーに出るサービス名。** `Messaging` の固定。設定値にするかは M7 で決める。

## ユーザーへの依頼

| 内容 | 状態 |
|---|---|
| ドメインの取得(Cloudflare に置く) | 済(2027-01-01。本番ドメイン `messaging.here`。公開までは検証環境にも使う) |
| この PC で Cloudflare にログインする(`pnpm exec cf auth login`) | 未 |
| GitHub に環境 `staging` を作る(管理者の権限が要る) | 未 |
| `project.inlang/cache/` を Git の管理から外す | 済(2027-01-01) |
| `tests/e2e/support/webauthn.ts` の削除 | 済(2027-01-01) |

### 検証環境の準備の手順

2027-01-01 の時点の状態。

- ゾーン `messaging.here` は Cloudflare にある(ネームサーバーは Cloudflare を向いている)。DNS のレコードはまだない。
- この PC の `cf` は未ログイン。ログインは PC 全体の設定(キーチェーン)に書き込むので、ユーザーが行う。
- GitHub の書き込み用アカウント `suzulabo` はリポジトリに書き込めるが、管理者ではない。変数とシークレットは設定できるが、環境の作成は 403 になる。
- GitHub の変数 `D1_LOCATION_HINT` は `apac` に設定済み。

ユーザーが行うこと(2 件)。

1. プロジェクトのフォルダで `pnpm exec cf auth login` を実行し、ブラウザで承認する。
2. GitHub の Settings → Environments → New environment で `staging` を作り、「Deployment branches and tags」を「Selected branches and tags」にして `dev` だけを足す。リポジトリが公開なので、反映用のトークンを `dev` 以外から使えないようにするため。`suzulabo` を管理者にしてもらえれば、Claude が行う。

その後に Claude が行うこと。

1. DNS に、名前 `*`、種類 AAAA、値 `100::`、プロキシ有効のレコードを足す(`cf dns records create`)。Room のサブドメインを Worker に届けるため。頂点のレコードは反映時に自動で作られる。
2. 反映用の API トークンを作る(`cf accounts tokens create`)。権限は Workers の編集、D1 の編集、このゾーンのルートと DNS に絞る。値は画面に出さず、そのまま `gh secret set CLOUDFLARE_API_TOKEN --env staging` に渡す。`CLOUDFLARE_ACCOUNT_ID` も同じ環境に入れる。ログインの権限でトークンを作れなければ、ユーザーにダッシュボードで作ってもらう(テンプレート「Edit Cloudflare Workers」に「D1: Edit」を足し、対象をこのアカウントとゾーンに絞る)。
3. 変数 `STAGING_BASE_DOMAIN` に `messaging.here` を入れる。これを入れると反映ジョブが動き始めるので、最後に行う。
4. `dev` に push して反映ジョブを通し、失敗を直す。

GitHub への書き込みは `GH_TOKEN="$(gh auth token --user suzulabo)"` を前に付け、`--repo announcing-app/messaging` を指定する。

- ゾーンの頂点をそのまま基準ドメインにする(Room は `xxxxxxxx.messaging.here`)。サブドメインの下に置くと、無料の証明書がワイルドカードを覆わない。
- 公開までは、検証環境のデータは作り直してよい(decisions.md「ドメイン」)。
- 乱造対策(M6)が入るまで、ドメインを知っている人は誰でも Room を作れる。ドメインは公開リポジトリの CI のログに出る。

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

## M2 への申し送り

- Room のデータは `src/worker/room/schema.ts` の最初のマイグレーションにある(`room`、`users`、`passkeys`、`passes`、`used_challenges`)。検証環境に反映した後は、書き換えずに追加する。
- Room の処理は `src/worker/room/index.ts`。HTTP(Cookie、接続元、入力の検査)は `src/worker/index.ts` が受け、Durable Object を RPC で呼ぶ。
- 試験の道具: 通し試験は `tests/e2e/support/flows.ts` の `openRoom()` で「Room を作って入った状態」を作れる。ワーカー層は `tests/worker/support/client.ts` の `Browser`(Cookie を持つ呼び出し役)と `openRoom()` / `enter()`。
- ソフト認証器に、操作の記録(`operations`)と、作成か認証の片方だけを失敗させる指定(`failNext(name, 'get')`)を足した。
- パスキーが無効になったとき(停止、再招待)に保存先から消す合図は、M2 で無効化を作るときに入れる。
- `tests/worker/fixtures/probe.ts`(試験用の Durable Object)は、Room が自分でアラームと WebSocket を使うようになったら不要。
- ワーカー層の試験は、ファイル単位でストレージが分かれる。テストごとではない。

## 実機チェックの結果

設計前の試験の結果は decisions.md の「実機で確かめた結果」にある。

## 記録

- 2027-01-01 設計を全員パスキーに改訂。試験ページ(`prf-test/`)で実機の前提を確認。計画を作成。
- 2027-01-01 `dev` ブランチを作成し、planning/ と prf-test/ を push。
- 2027-01-01 M0 の 1 回目。雛形、試験の 3 層(単体 28、ワーカー 21、通し 17)、ソフト認証器、CI、CLAUDE.md とスキルを作成。検証環境への反映は依頼待ち。
- 2027-01-01 M1 の 1 回目。Room の作成、パスキーの登録、鍵の包み、入室証、入り直し、「Room を開く」を実装。試験は単体 51、ワーカー 46、通し 32。
- 2027-01-01 本番ドメイン `messaging.here` を取得。公開までは検証環境にも使うと決定。検証環境の準備は、Cloudflare へのログインと GitHub の環境の作成(どちらもユーザー)待ち。
