# 進捗

セッションの終わりに更新する。

| 段階 | 状態 | メモ |
|---|---|---|
| M0 土台 | 進行中 | ローカルの完了条件は達成。残りは検証環境への反映(下の依頼待ち)と PR |
| M1 パスキーで入る | 未着手 | |
| M2 招待とメンバー | 未着手 | |
| M3 メッセージ | 未着手 | |
| M4 画像 | 未着手 | |
| M5 ホーム画面アプリと通知 | 未着手 | |
| M6 運用 | 未着手 | |
| M7 仕上げと公開 | 未着手 | |

## 次にやること

1. 下の依頼(検証用ドメインと API トークン)が済んだら、`dev` に push して検証環境への反映ジョブを通す。反映の手順(`scripts/migrate-remote-d1.mjs`、`cf deploy`)は実際の環境でまだ動かしていないので、最初の 1 回は失敗を直す前提で見る。
2. 反映が通ったら M0 の PR をまとめる(main から PR 用のブランチを切る。planning/ と prf-test/ は入れない)。
3. 依頼が済むのを待たずに M1 に入ってよい。M0 の PR は反映の確認後にまとめる。

## ユーザーへの依頼

| 内容 | 状態 |
|---|---|
| 検証用ドメインの取得(Cloudflare に置く) | 未 |
| Cloudflare の API トークンを GitHub に登録 | 未 |
| `project.inlang/cache/` を Git の管理から外す | 済(2027-01-01) |

### 検証環境の準備の手順

1. 検証用ドメインを取得し、Cloudflare にゾーンとして追加する。**ゾーンの頂点をそのまま基準ドメインにする**(例: `example.dev` なら Room は `xxxxxxxx.example.dev`)。サブドメインの下に置くと、無料の証明書がワイルドカードを覆わない。
2. そのゾーンの DNS に、名前 `*`、種類 AAAA、値 `100::`、プロキシ有効のレコードを 1 つ追加する(Room のサブドメインを Worker に届けるため)。頂点のレコードは反映時に自動で作られる。
3. API トークンを作る。テンプレート「Edit Cloudflare Workers」を元に、アカウントの権限に「D1: Edit」を足し、対象をこのアカウントと検証用ゾーンに絞る。権限が足りなければ反映ジョブのエラーに出るので、そのとき足す。
4. GitHub に登録する(`<...>` を置き換える)。

```
GH_TOKEN="$(gh auth token --user suzulabo)" gh api -X PUT repos/announcing-app/messaging/environments/staging
GH_TOKEN="$(gh auth token --user suzulabo)" gh secret set CLOUDFLARE_API_TOKEN --env staging --repo announcing-app/messaging
GH_TOKEN="$(gh auth token --user suzulabo)" gh secret set CLOUDFLARE_ACCOUNT_ID --env staging --repo announcing-app/messaging
GH_TOKEN="$(gh auth token --user suzulabo)" gh variable set STAGING_BASE_DOMAIN --repo announcing-app/messaging --body '<検証用ドメイン>'
GH_TOKEN="$(gh auth token --user suzulabo)" gh variable set D1_LOCATION_HINT --repo announcing-app/messaging --body 'apac'
```

- `STAGING_BASE_DOMAIN` が未設定の間、反映ジョブは自動でスキップされる。
- リポジトリは公開なので、GitHub の Settings → Environments → staging で、反映できるブランチを `dev` だけに絞っておくとよい。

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

## M1 への申し送り

- 試験の道具: `tests/e2e/support/fixtures.ts` の `device()` が、スマホの画面サイズのブラウザとソフト認証器の組を作る。同じ認証器を渡すと「同期された別の端末」、渡さなければ「系統の違う端末」。`prf: 'get-only'` が Samsung Pass の挙動。
- `tests/e2e/passkey.spec.ts` はページの中で直接 WebAuthn を呼んでいる。M1 で画面ができたら、画面の操作に置き換える。
- `tests/worker/fixtures/probe.ts`(試験用の Durable Object)は、Room が自分でアラームと WebSocket を使うようになったら不要。
- ワーカー層の試験は、ファイル単位でストレージが分かれる。テストごとではない。

## 実機チェックの結果

設計前の試験の結果は decisions.md の「実機で確かめた結果」にある。

## 記録

- 2027-01-01 設計を全員パスキーに改訂。試験ページ(`prf-test/`)で実機の前提を確認。計画を作成。
- 2027-01-01 `dev` ブランチを作成し、planning/ と prf-test/ を push。
- 2027-01-01 M0 の 1 回目。雛形、試験の 3 層(単体 28、ワーカー 21、通し 17)、ソフト認証器、CI、CLAUDE.md とスキルを作成。検証環境への反映は依頼待ち。
