# 公開の手順

`messaging.here` を本番にするときの手順。**始める時期はユーザーが決める**(ここまでは Claude が進める)。
いま `messaging.here` には検証環境(Worker と D1 の名前は `messaging-staging`)が載っている。本番の Worker(`messaging`)に付け替える。

一般的な手順は `docs/self-hosting.md`、日々の操作は `docs/operating.md` にある。ここにはこのサービスに固有のことだけを書く。

## 始める前に決めること(ユーザー)

| 決めること | 補足 |
|---|---|
| 利用規約とプライバシーポリシー | 置き場所はどこでもよい(https のページ)。`pnpm operator ... legal` でリンクを設定すると、Room を作る画面と招待を受ける画面に出る |
| 電気通信事業法の届出が要るか | 他人の通信を仲立ちするサービスにあたる可能性がある。無料や個人運営での扱いは、総務省の窓口か専門家に確認する |
| 通報や問い合わせの窓口 | 規約かポリシーに書く。運営者は Room の中身を読めないので、できるのは削除だけ(`docs/operating.md`) |
| 最初は誰に使わせるか | 受付を「コードのみ」にして始めると安全(`creation code`) |
| 公開後の検証環境 | 続けるなら、別に登録したドメインが要る(パスキーがドメインに結びつくため)。続けないなら、`dev` への push は検査だけになる |
| Cloudflare のプラン | 無料プランでも動く。全部の Room を合わせて 5GB まで。Room に書き込める行は、アカウント全体で 1 日 10 万行まで(メッセージ 1 件で 8 行と、読んだ人と通知した端末ごとに 1 行。5 人の Room なら、全部を合わせて 1 日 6,000 件ほど)。超えると翌日の朝 9 時(日本時間)まで全部の Room が止まる。2027-01-02 に、試験だけで実際に超えた。**検証環境を同じアカウントで続けると、試験が本番の枠を使ってしまう** |
| GitHub の安全機能 | 2027-01-02 の時点で、すべてオフ。リポジトリの Settings → Advanced Security で、**Private vulnerability reporting**(脆弱性を非公開で知らせてもらう窓口)、**Dependabot alerts**(使っている部品の脆弱性の知らせ)、**Secret scanning** をオンにするとよい。どれも公開リポジトリでは無料 |
| 検索に出すか | いまは全ページに「検索に載せない」の印がある(`index.html` の `noindex`)。Room は載せないままがよい。入口のページだけ載せたい場合は、直しが要る |

## 手順

1. **検証環境への反映を止める。** GitHub の変数 `STAGING_BASE_DOMAIN` を空にする。別のドメインで続けるなら、その名前にする。
2. **検証環境を消す(ユーザーが実行)。** Worker `messaging-staging` と D1 `messaging-staging` を消す。Worker を消すと、中の Room もすべて消え、`messaging.here` が空く。試験用の Room と、試験で作ったパスキーの登録はここで全部なくなる。
3. **GitHub に環境 `production` を作る。** 使えるブランチは `main` だけにする。シークレットは `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID`、リポジトリの変数は `PRODUCTION_BASE_DOMAIN`(`messaging.here`)。トークンに要る権限は `docs/self-hosting.md`。
4. **ゾーンの設定を確かめる。** 「常に HTTPS を使用」と TLS 1.2 以上、Web Analytics のオフは設定済み(2027-01-02)。Rocket Loader、メールアドレスの難読化、Zaraz がオフかを見る。
5. **反映する。** GitHub の Actions で「Deploy to production」を `main` から起動する。
6. **運営の設定をする。** Turnstile のウィジェットを作ってキーを設定し、知らせる先と、規約のリンクを設定する。
7. **確かめる。** 実際の端末で Room を作り、別の人を招待し、通知を受け取る。自動では確かめられないことの一覧は decisions.md「実機で未確認の点」。
8. **片付ける。** `planning/` と `prf-test/` を消す(ユーザーが実行)。`CLAUDE.md` の「Environments」と「The project has not launched」の段落を公開後の決まりに書き換え、`README.md` の「This project has not been released yet」の段落を消す(Claude に頼めばよい)。

## 公開したあとに変わること

- 保存したデータと、暗号の形式、パスキーの中の ID の形式は、もう変えられない。変えるときは、古い形式を読める版を足す。
- D1 と Room のマイグレーションは、追加だけにする。
- 本番に試験を向けない。
