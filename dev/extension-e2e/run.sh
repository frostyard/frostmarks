#!/bin/sh
# Runs the extension's browser checks (docs/plans/0002-browser-extension.md,
# P2-S4) in the Incus sandbox: an ephemeral Debian 13 container with Chromium
# and Firefox ESR, lodge's development build with frostmarks staged, the
# logging forwarder as the browsers' proxy, the E2E extension, and a nested
# folder seeded through marksctl.
#
#   make extension-e2e            (network, Incus and the nsl machine)
#
# It builds the E2E extension (make extension-build E2E=1), the web UI, the
# frostmarks binaries and install tree, and lodge's development build at
# LODGE_SHA, then runs the runner in the container and writes
# build/extension-e2e-report/report.{json,md}. The sandbox rules are in
# /var/lib/openbot/OpenBot/Shared/incus-sandbox.md: an ephemeral instance,
# deleted at the end; never stop another one.
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
. "$repo/dev/extension-e2e/incus-instance.sh"
lodge_sha=${LODGE_SHA:-3b14dd0cf2a1303ac91988cb51908ad375d8a69e}
nsl_machine=${NSL_MACHINE:-}
base=${BASE:-$(git -C "$repo" rev-parse origin/main 2>/dev/null || echo unknown)}
head=${HEAD:-$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo unknown)}
name=${EXTENSION_E2E_NAME:-$(new_instance_name frostmarks-extension-e2e)}
token=$(new_instance_token)
image=${EXTENSION_E2E_IMAGE:-}
port=${LODGE_E2E_PORT:-8600}
proxy_port=${EXTENSION_E2E_PROXY_PORT:-8608}
site_port=${EXTENSION_E2E_SITE_PORT:-8602}
out=$repo/build/extension-e2e-report
build=$repo/build/extension-e2e
launched=0
cleanup() {
	status=$?
	trap - EXIT INT TERM
	if [ "$launched" = 1 ]; then
		instance_delete "$name" "$token"
	fi
	exit "$status"
}
trap cleanup EXIT INT TERM
# A fresh clone's mise config is untrusted; trust only the 2 clones this script
# builds from.
if command -v mise >/dev/null 2>&1; then
	mise trust "$repo" >/dev/null 2>&1 || true
fi
if [ "${EXTENSION_E2E_SKIP_BUILD:-}" != 1 ]; then
	echo "run.sh: building the E2E extension and the web UI"
	nsl=${nsl_machine:+NSL_MACHINE=$nsl_machine}
	env $nsl make -C "$repo" extension-build E2E=1 web-build >/dev/null
	[ -f "$repo/build/extension-e2e/firefox/manifest.json" ] || { echo "run.sh: build/extension-e2e is missing" >&2; exit 1; }
	echo "run.sh: building the frostmarks binaries and the install tree"
	mkdir -p "$build/bin"
	CGO_ENABLED=0 go build -C "$repo" -trimpath -o "$build/bin/" ./cmd/frostmarksd ./cmd/marksctl
	go build -C "$repo" -trimpath -o "$build/forwarder" ./dev/extension-e2e/forwarder
	go run -C "$repo" ./internal/cmd/stage -version 0.0.0 -bin "$build/bin" -web "$repo/web/dist" -out "$build/root" \
		-extension-unsigned "$repo/build/extension-e2e"
	echo "run.sh: building lodge $lodge_sha"
	lodge=$repo/build/lodge-src
	if [ ! -d "$lodge/.git" ]; then
		git clone -q https://github.com/frostyard/lodge.git "$lodge"
	fi
	git -C "$lodge" fetch -q origin
	git -C "$lodge" checkout -q "$lodge_sha"
	if command -v mise >/dev/null 2>&1; then
		mise trust "$lodge" >/dev/null 2>&1 || true
	fi
	env $nsl make -C "$lodge" e2e-build shell-build >/dev/null
fi
for f in "$repo/build/extension-e2e/firefox/manifest.json" "$build/bin/frostmarksd" \
	"$build/root/usr/share/lodge/apps/marks/web/extension/files.json" "$build/forwarder" \
	"$repo/build/lodge-src/build/lodge-e2e" "$repo/build/lodge-src/build/lodge-hearthapp"; do
	[ -f "$f" ] || { echo "run.sh: $f is missing; run without EXTENSION_E2E_SKIP_BUILD" >&2; exit 1; }
done
${INCUS:-incus} list minideb: --project openbot-sandbox >/dev/null
if [ -z "$image" ]; then
	image=$(${INCUS:-incus} image list minideb: --format json | python3 -c '
import json, sys
images = [i for i in json.load(sys.stdin) if i.get("type") == "container" and "Debian" in (i.get("properties", {}).get("description") or "")]
print(images[0]["fingerprint"] if images else "")')
fi
[ -n "$image" ] || { echo "run.sh: no Debian container image on the minideb remote" >&2; exit 1; }
echo "run.sh: starting $name ($image)"
if ! instance_launch "$name" "$image" "$token" 3GiB; then
	echo "run.sh: the launch failed; a partial instance is reclaimed only if it carries this run's token" >&2
	exit 1
fi
launched=1
echo "run.sh: installing Chromium, Firefox ESR, Node and Python"
${INCUS:-incus} exec "$name" -- env DEBIAN_FRONTEND=noninteractive sh -c '
	apt-get update -q &&
	apt-get install -y -q --no-install-recommends chromium firefox-esr nodejs python3 ca-certificates >/dev/null' >/dev/null
echo "run.sh: staging the build, the harness and lodge"
${INCUS:-incus} exec "$name" -- mkdir -p /srv/root /srv/out /srv/site /srv/dl /srv/lodge/build /srv/lodge/dev /srv/lodge/shell /srv/bin
tar -C "$build/root" -cf - . | ${INCUS:-incus} exec "$name" -- tar -C /srv/root -xf -
for b in frostmarksd marksctl; do ${INCUS:-incus} file push "$build/bin/$b" "$name/srv/bin/$b" >/dev/null; done
${INCUS:-incus} file push "$build/forwarder" "$name/srv/forwarder" >/dev/null
tar -C "$repo/dev/extension-e2e/runner" -cf - . | ${INCUS:-incus} exec "$name" -- sh -c 'mkdir -p /srv/runner && tar -C /srv/runner -xf -'
${INCUS:-incus} exec "$name" -- mkdir -p /srv/ext/firefox /srv/ext/chromium
tar -C "$repo/build/extension-e2e/firefox" -cf - . | ${INCUS:-incus} exec "$name" -- tar -C /srv/ext/firefox -xf -
tar -C "$repo/build/extension-e2e/chromium" -cf - . | ${INCUS:-incus} exec "$name" -- tar -C /srv/ext/chromium -xf -
for b in lodge-e2e lodgectl lodge-fakeapp lodge-hearthapp; do ${INCUS:-incus} file push "$repo/build/lodge-src/build/$b" "$name/srv/lodge/build/$b" >/dev/null; done
${INCUS:-incus} file push "$repo/build/lodge-src/dev/e2e.sh" "$name/srv/lodge/dev/e2e.sh" >/dev/null
tar -C "$repo/build/lodge-src/shell/dist" -cf - . | ${INCUS:-incus} exec "$name" -- sh -c 'mkdir -p /srv/lodge/shell/dist && tar -C /srv/lodge/shell/dist -xf -'
# The 4 pages: 2 distinguishable bookmarks per browser, named by their title.
${INCUS:-incus} exec "$name" -- sh -c "
	printf '<!doctype html><title>Firefox Alpha</title><h1>Firefox Alpha</h1>' > /srv/site/firefox-a.html
	printf '<!doctype html><title>Firefox Beta</title><h1>Firefox Beta</h1>' > /srv/site/firefox-b.html
	printf '<!doctype html><title>Chromium Alpha</title><h1>Chromium Alpha</h1>' > /srv/site/chromium-a.html
	printf '<!doctype html><title>Chromium Beta</title><h1>Chromium Beta</h1>' > /srv/site/chromium-b.html
	for f in /srv/runner/*.mjs; do node --check \"\$f\"; done
"
echo "run.sh: the wire checks' guards"
${INCUS:-incus} exec "$name" -- node --test /srv/runner/flow.test.mjs
echo "run.sh: starting the test pages, the forwarder and lodge"
${INCUS:-incus} exec "$name" -- sh -c "
	cd /srv/site && nohup python3 -m http.server $site_port --bind 127.0.0.1 >/srv/out/site.log 2>&1 &
	: > /srv/out/forwarder.jsonl
	nohup /srv/forwarder --listen 127.0.0.1:$proxy_port --log /srv/out/forwarder.jsonl >/srv/out/forwarder.log 2>&1 &
	nohup env FAKE_APPS=0 LODGE_PORT=$port LODGE_CONTENT_PORT=$((port + 1)) LODGE_APP_USER=lodgeapp /srv/lodge/dev/e2e.sh /srv/root >/srv/out/lodge.log 2>&1 &
"
i=0
until ${INCUS:-incus} exec "$name" -- sh -c "grep -q '^lodge (development build)' /srv/out/lodge.log" 2>/dev/null; do
	i=$((i + 1))
	[ "$i" -le 300 ] || { echo "run.sh: lodge did not start:" >&2; ${INCUS:-incus} exec "$name" -- cat /srv/out/lodge.log >&2; exit 1; }
	sleep 0.2
done
${INCUS:-incus} exec "$name" -- env LODGE_ROOT=/srv/root /srv/lodge/build/lodgectl allow admin e2e@example.com >/dev/null
${INCUS:-incus} exec "$name" -- sh -c "
	LODGE_ROOT=/srv/root LODGE_APP_USER=lodgeapp nohup /srv/bin/frostmarksd -lodge -state-dir /srv/state -socket /srv/run/frostmarks.sock >/srv/out/marks.log 2>&1 &
	for i in \$(seq 1 100); do [ -S /srv/root/run/lodge/apps/marks.sock ] && break; sleep 0.1; done
	LODGE_ROOT=/srv/root /srv/lodge/build/lodgectl reload >/dev/null
	LODGE_ROOT=/srv/root /srv/lodge/build/lodgectl status | grep -q 'marks' || { cat /srv/out/marks.log; exit 1; }
	/srv/bin/marksctl -socket /srv/run/frostmarks.sock create-folder /reading
	/srv/bin/marksctl -socket /srv/run/frostmarks.sock create-folder /reading/later
"
echo "run.sh: running the browser checks"
mkdir -p "$out"
set +e
${INCUS:-incus} exec "$name" -- env \
	LODGE_ORIGIN="http://127.0.0.1:$port" MARKS_FOLDER=/reading/later \
	MARKSCTL=/srv/bin/marksctl MARKS_SOCKET=/srv/run/frostmarks.sock \
	FORWARDER_LOG=/srv/out/forwarder.jsonl FORWARDER_ADDR="http://127.0.0.1:$proxy_port" DOWNLOAD_DIR=/srv/dl \
	EXTENSION_FIREFOX=/srv/ext/firefox \
	EXTENSION_CHROMIUM=/srv/ext/chromium \
	PAGE_FIREFOX_A="http://127.0.0.1:$site_port/firefox-a.html" \
	PAGE_FIREFOX_B="http://127.0.0.1:$site_port/firefox-b.html" \
	PAGE_CHROMIUM_A="http://127.0.0.1:$site_port/chromium-a.html" \
	PAGE_CHROMIUM_B="http://127.0.0.1:$site_port/chromium-b.html" \
	REPORT_DIR=/srv/out BASE="$base" HEAD="$head" LODGE_SHA="$lodge_sha" \
	node --experimental-websocket /srv/runner/main.mjs
status=$?
set -e
${INCUS:-incus} exec "$name" -- tar -C /srv/out -cf - report.json report.md 2>/dev/null | tar -C "$out" -xf - 2>/dev/null || true
echo "run.sh: report: $out/report.md"
if [ "$status" -ne 0 ]; then
	echo "run.sh: the browser checks failed" >&2
	exit "$status"
fi
