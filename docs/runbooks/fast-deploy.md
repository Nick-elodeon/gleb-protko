# Fast deploy (about 3–5 min, no GitHub image build)

1. Build in the sandbox: `bash deploy/ship-pack.sh <build-dir> <out-dir>` (cache in build-dir makes repeat builds incremental).
2. Move the `ship.tgz.part-*` files to the Mac folder `Gleb Protko/.ship/` (device_commit_files, ≤24 MB each), `cat` them into `ship.tgz`.
3. `scp` with the Lightsail key (`LightsailDefaultKey-eu-north-1.pem`, in the `Gleb Protko` folder) to `ubuntu@16.192.49.44:/home/ubuntu/ship.tgz`.
4. On the server: `cd ~/gleb-protko && sudo bash deploy/ship-apply.sh /home/ubuntu/ship.tgz <git-sha>`.
   It builds a thin image on `gleb-protko:base`, restarts, checks `.next/BUILD_ID` == sha and `/login` answers, otherwise rolls back.
5. If `package-lock.json` changed, ship-apply exits 3: use the normal GitHub image + `deploy/pull-update.sh`.

`deploy/auto-update.sh` skips images that carry the label `gp.ship`, so GitHub never rolls back a fast deploy.
Note: `/api/version` needs a login; use `.next/BUILD_ID` inside the web container instead.
Keep disk under control: `sudo docker image prune -f && sudo docker builder prune -f` (server was at 97%).
