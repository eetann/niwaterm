---
title: 別のPC・スマホから繋ぐ
description: ふだん使っているPCのniwatermへ、外出先の別のPCからTailscale経由で繋ぎ、同じタブを見て操作するための設定
---

ふだん使っているPC（ホストPC）のniwatermへ、外出先の別のPCから繋げる。ホストPCで動かしているビルドやAIエージェントの様子を見たり、`niwa`コマンドでタブを操作したりできる。

繋ぐには[Tailscale](https://tailscale.com/)を使う。ホストPCのTailscaleのアドレスで待ち受け、**ホストPCと同じTailscaleのアカウントでログインしたデバイスからだけ**繋がる。ルーターの設定やパスワードは必要ない。

今は別のPCの`niwa`コマンドから繋げる。niwatermのウィンドウやスマホから繋ぐ機能は準備中。

## 準備する

ホストPCと、繋ぐ側のデバイスの両方にTailscaleのアプリを入れ、同じアカウントでログインしておく。

ホストPCを閉じたりスリープさせたりすると繋がらない。

## ホストPCで繋げるようにする

デフォルトでは、外からは繋がらない。繋げるようにするのはホストPCだけでよい。一度開けば、ホストPCのniwatermを起動し直しても開いたまま。

### コマンドパレットから

コマンドパレットで「Open Remote Access」を選び、確認のダイアログで「開く」を押す。待ち受けているアドレスが画面の右下に出る。

やめるときは「Close Remote Access」を選ぶ。

### CLIから

`niwa server remote open`を実行すると、待ち受けているアドレスを表示する。

```sh
niwa server remote open
# open on port 47321
# listening: 100.101.102.103:47321
```

ポートはデフォルトの番号を使い、ほかのアプリが使っていれば空いている番号を選ぶ。一度決まった番号は、閉じるまで変わらない。番号を決めたいときは`--port`で指定する。

今の様子は`niwa server remote show`で、やめるときは`niwa server remote close`で行う。閉じると、繋いでいた別のPCも切れる。

```sh
niwa server remote show
niwa server remote close
```

## 別のPCから繋ぐ

別のPCでは、環境変数`NIWATERM_SERVER_ADDRESS`にホストPCのアドレスとポートを入れて`niwa`を実行する。アドレスはTailscaleのデバイス名（MagicDNSの名前）でもよい。

```sh
export NIWATERM_SERVER_ADDRESS=my-desktop:47321
niwa list
```

別のPCからでも、ホストPCの中と同じ操作ができる。ただし、外から止めると起動し直せなくなるので、`niwa server stop`と`niwa server remote open`・`close`はホストPCでだけ実行できる。

ホストPCのファイルを指すオプション（`--cwd`など）には、ホストPCでのパスを渡す。

## 繋がらないとき

- ホストPCで`niwa server remote show`を実行し、待ち受けているアドレスが出るか確かめる。`last error`が出ていれば、ホストPCのTailscaleが繋がっていない・ポートが使われているなどの理由で開けていない。開けるまで、niwatermがしばらくおきに試し直す
- 「接続を断られました」と出るときは、繋ぐ側のデバイスがホストPCと別のTailscaleアカウントでログインしている
