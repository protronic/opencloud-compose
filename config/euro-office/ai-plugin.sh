#!/bin/sh
# Provides the AI plugin of Euro Office for ai/euro-office.yml.
#
# Downloads the archive of one commit of Euro-Office/plugins, checks its
# SHA-256, packs the AI plugin with the pack script of that repository
# (packer/pack.py, which points the plugin pages at the local helper folder
# v1/) and writes
#   <dest>/ai  the plugin (sdkjs-plugins/content/ai, AGPL-3.0-only), unchanged
#   <dest>/v1  the plugin helpers the pages load (sdkjs-plugins/v1)
# Both belong into sdkjs-plugins/ of the document server. The plugin is only
# downloaded; none of its code is part of this repository.
#
# If <dest> already holds the plugin of this commit (marker file), nothing is
# done and no network is needed.
#
# Usage: PLUGIN_REF=<full commit hash> PLUGIN_SHA256=<sha256 of the archive> ai-plugin.sh <dest>
# Needs: python3, tar, sha256sum, grep.
set -eu

dest=${1:?usage: ai-plugin.sh <dest>}
repo=${PLUGIN_REPO:-Euro-Office/plugins}
ref=${PLUGIN_REF:?set PLUGIN_REF to a full commit hash of $repo}
sha256=${PLUGIN_SHA256:?set PLUGIN_SHA256 to the SHA-256 of the archive of that commit}
url=https://github.com/$repo/archive/$ref.tar.gz
# written last, so a run that was interrupted starts again
marker=$dest/ai/.ai-plugin-ref

if [ "$(cat "$marker" 2>/dev/null || true)" = "$ref" ] &&
	[ -f "$dest/ai/config.json" ] && [ -f "$dest/v1/plugins.js" ]; then
	echo "ai-plugin: $dest already holds $repo@$ref, nothing to do"
	exit 0
fi

umask 022
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "ai-plugin: downloading $url"
python3 -c 'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])' \
	"$url" "$work/plugins.tar.gz"
if ! echo "$sha256  $work/plugins.tar.gz" | sha256sum -c - >/dev/null 2>&1; then
	echo "ai-plugin: checksum of $url is not $sha256" >&2
	echo "ai-plugin: it is $(sha256sum "$work/plugins.tar.gz" | cut -d' ' -f1)" >&2
	exit 1
fi

# only the pack script, the AI plugin and the helpers: pack.py packs every
# plugin it finds in sdkjs-plugins/content/
top=plugins-$ref
mkdir "$work/src"
tar -xzf "$work/plugins.tar.gz" -C "$work/src" \
	"$top/packer" "$top/sdkjs-plugins/content/ai" "$top/sdkjs-plugins/v1" "$top/LICENSE"

# -B: no __pycache__ next to the sources
(cd "$work/src/$top" && python3 -B packer/pack.py)
mkdir "$work/ai"
python3 -m zipfile -e "$work/src/$top/artifacts/ai.plugin" "$work/ai"
if [ ! -f "$work/ai/config.json" ]; then
	echo "ai-plugin: the packed plugin has no config.json" >&2
	exit 1
fi

# same files as scripts/bundle.sh of the repository copies for the image
mkdir "$work/v1"
for file in plugins.js plugins-ui.js plugins.css 3rd-Party.txt; do
	cp "$work/src/$top/sdkjs-plugins/v1/$file" "$work/v1/"
done
cp "$work/src/$top/LICENSE" "$work/v1/"

# the pages of the plugin must not load anything from another host
# (same check as scripts/check-bundle.sh of the repository)
ext="[\"']?(https?:)?//"
if find "$work/ai" "$work/v1" \( -name '*.html' -o -name '*.css' \) -exec grep -HnEi \
	"<script[^>]*src=$ext|<link[^>]*href=$ext|@import[^;]*$ext|url\\($ext" {} +; then
	echo "ai-plugin: the plugin loads external assets" >&2
	exit 1
fi

# empty the folders instead of replacing them: they are mount points of volumes
for dir in ai v1; do
	mkdir -p "$dest/$dir"
	find "$dest/$dir" -mindepth 1 -delete
	cp -R "$work/$dir/." "$dest/$dir/"
done
echo "$ref" >"$marker"
echo "ai-plugin: wrote $repo@$ref to $dest/ai and $dest/v1"
