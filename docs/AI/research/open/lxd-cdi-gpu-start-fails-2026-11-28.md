# GPU (CDI) を付けた LXD のコンテナが起動しない (2026-11-28)

2026-11-28 に `rag-system-dev` を `lxc restart` したら、止まったあと起動しなかった。GPU の機器を外すと起動した。この文書は事実だけを書く。直し方はまだ決めていない。

## 起きたこと

- `lxc restart rag-system-dev` で、止めるところまでは進んだ。そのあとの `forkstart` が exit status 1 で失敗した。もう一度 `lxc start` しても同じだった。
- `lxc info --show-log rag-system-dev`:

```
ERROR utils - lxc_mkdir_p:240 - Permission denied - Failed to create directory "/var/snap/lxd/common/lxc//var/run/nvidia-container-devices"
ERROR conf - mount_entry_create_dir_file:2383 - Permission denied - Failed to create directory "/var/snap/lxd/common/lxc//var/run/nvidia-container-devices/void"
ERROR conf - lxc_setup:3920 - Failed to setup mount entries
```

- GPU の機器 (`gpu`: `gputype=physical id=nvidia.com/gpu=all mode=0666`) を外すと、起動した。外す前の機器の一覧は `~/rag-system-dev-devices-2026-11-28.yaml` に写した。

## 使い捨てのコンテナで試した

`images:alpine/3.22` から `gpu-probe-tmp` を作り、同じ GPU の機器を付けて起動した。同じマウントで失敗した (Alpine の `/var/run` は symlink で、そこで止まった)。

```
ERROR utils - open_without_symlink:1196 - Too many levels of symbolic links - run in /var/snap/lxd/common/lxc//var/run/nvidia-container-devices/void was a symbolic link!
ERROR conf - mount_entry:2202 - Failed to mount ".../devices/gpu-probe-tmp/cdi.disk.gpu.var-run-nvidia--container--devices-void" on "/var/snap/lxd/common/lxc//var/run/nvidia-container-devices/void"
```

`rag-system-dev` だけの問題ではない。このホストで `nvidia.com/gpu=...` の CDI の機器を付けたコンテナは、今は起動できない。試したコンテナは消した。像 (`a8345396fcb0`、Alpine 3.22) はホストの像の置き場に残っている。

## 周りの事実

- NVIDIA Container Toolkit は 1.20.2-1 (`nvidia-container-toolkit`・`libnvidia-container1`・`libnvidia-container-tools`)。2026-11-20 07:04 に入った。
- `/var/run/cdi/nvidia.yaml` (2026-11-20 07:04) に、問題のマウントがある。

```yaml
- hostPath: /dev/null
  containerPath: /var/run/nvidia-container-devices/void
  options: [ro, nosuid, nodev, bind]
```

- LXD の snap は 5.21.10-374951f (rev 41505)。`refresh-date` は 2026-11-27 10:39 JST (自動の更新)。
- 同じ `nvidia.com/gpu=all` を持つほかのコンテナの、最後に起動した時:
  - `ai-router-dev`: 2026-11-22 16:13
  - `rag-system-demo`: 2026-11-25 12:41

  どちらも LXD の更新より前で、今は動いている。次に止めると、同じように起動しないとみられる (止めて試してはいない)。
- 2026-11-20 (toolkit 1.20.2) から 11-27 (LXD の更新) までの間に、`rag-system-demo` は 11-25 に起動できている。toolkit 1.20.2 の spec と LXD の更新が重なって起きたとみられる。どちらが原因かは切り分けていない。
- 失敗するのは、LXC がコンテナの rootfs の中に `/var/run/...` のマウント先を作るところ。Ubuntu も Alpine も `/var/run` は `/run` への symlink。

## 今の dev

- `rag-system-dev` は GPU の機器なしで動いている。ffmpeg の HW 加速 (CUDA/NVENC) は使えず、ソフトウェアに落ちる。
- 戻す行: `lxc config device add rag-system-dev gpu gpu gputype=physical id=nvidia.com/gpu=all mode=0666`。今のまま足すと、次の起動で同じように失敗する。

## 原因 (2026-11-30 に追記)

- LXD は CDI の spec を**自分の中で作る**。ホストの `/var/run/cdi/nvidia.yaml` は読まない。LXD のデーモンの本体
  (`/snap/lxd/<rev>/sbin/lxd`) が、NVIDIA Container Toolkit の Go のライブラリを抱えている。
- 2 つの版で、抱えているライブラリの版と、問題のマウントの有無が違う。

| snap の rev | LXD | 抱えている toolkit | `/var/run/nvidia-container-devices` の文字列 |
| --- | --- | --- | --- |
| 41296 (今は disabled、残っている) | 5.21.9 | v1.20.1 | 無い |
| 41505 (11-27 10:39 に自動で更新、今の版) | 5.21.10 | v1.20.2 | ある |

- snap に入っている `nvidia-ctk` の CLI は、どちらの rev も 1.20.1。CLI ではなく、デーモンが抱えるライブラリの差。
- toolkit 1.20.2 は、CDI の spec に `/dev/null` を `/var/run/nvidia-container-devices/void` へ bind するマウントを足した。
  1.20.1 では、ここは環境変数 (`void`) だけだった。上流の報告: NVIDIA/nvidia-container-toolkit#2226
  (user namespace の中のコンテナで、このマウントが失敗する。報告は Kubernetes の `hostUsers: false`。1.20.1 に戻して
  spec を作り直すと直る、とある)。
- LXC は、そのマウント先をコンテナの rootfs の中に作ろうとする。`/var/run` は `/run` への symlink なので、作れずに止まる
  (11-28 の記録のエラー)。
- まとめ: 11-27 の LXD の自動更新が、toolkit 1.20.2 の spec の変更を持ち込んだ。コンテナや GPU の設定の問題ではない。
- ホストの toolkit (`nvidia-container-toolkit` 1.20.2、`nvidia-cdi-refresh` のユニットが `/var/run/cdi/nvidia.yaml` を作る) は、
  LXD のコンテナの起動には関わらない。

## インストーラの関わり (2026-11-30 に追記)

- `setup/host/40-lxd.sh` の `launch_container` は、GPU を付けるとき、毎回コンテナを `lxc stop --force` してから起動する。
- 起動に失敗したら GPU を外して起動し直す道 (`start_lxd_container_with_fallback`) がある。ただし、失敗の判定
  `is_lxd_gpu_start_failure` は `lxc start` の出力の文字で見る。この失敗の言葉 (`Failed to setup mount entries` など) は
  `lxc info --show-log` に出て、判定の文字のどれにも当たらない。そのため、11-29 に dev のインストーラを流したとき、
  コンテナは止まったまま戻らなかった。
