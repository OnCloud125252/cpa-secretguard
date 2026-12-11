#!/bin/sh
# Copies the plugin into a CLIProxyAPI plugin directory and removes other
# versions of it. CLIProxyAPI loads the highest version when several exist, so a
# rollback must remove the newer file.
#
#   install.sh <plugins>/linux/amd64
set -eu

target=${1:?usage: install.sh <plugin directory>}
cd /plugin
sha256sum -c SHA256SUMS
name=$(ls secretguard-v*.so)

mkdir -p "$target"
# CLIProxyAPI ignores the temporary name, so it never loads a half-written file.
cp "$name" "$target/.$name.tmp"
mv "$target/.$name.tmp" "$target/$name"
for old in "$target"/secretguard-v*.so; do
  if [ "$old" != "$target/$name" ]; then
    rm -f "$old"
  fi
done
echo "installed $name"
