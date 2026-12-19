#!/usr/bin/env bash
set -euo pipefail

# Shared by warm and cold browser installs; never changes APT signature policy.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sudo -n python3 "$script_dir/configure-playwright-apt-mirror.py"

archive_dir=/var/cache/pali-playwright-apt
# Check the sandbox identity through every parent, including on a cold cache.
sudo -u _apt test -x "$archive_dir"
sudo -u _apt sh -ec 'probe=$(mktemp "$1/partial/.access-check.XXXXXX"); rm -f -- "$probe"' sh "$archive_dir"
echo 'Verified _apt cache traversal and sandboxed partial-file creation'

shopt -s nullglob
archives=("$archive_dir/"*.deb)
if [ "${#archives[@]}" -eq 0 ]; then exit 0; fi
# Bound both stalled transports and the complete metadata refresh. Run timeout
# as root so it can terminate APT's privileged acquisition workers as well.
# Authenticate cached packages against the same sources used at install time.
sources=/etc/apt/sources.list.d/ubuntu.sources
if [[ ! -s $sources ]]; then sources=/etc/apt/sources.list; fi
ubuntu=(-o "Dir::Etc::sourcelist=$sources" -o Dir::Etc::sourceparts=-)
timeout_command=timeout
if [ -x /usr/bin/gnutimeout ]; then timeout_command=/usr/bin/gnutimeout; fi
sudo -n "$timeout_command" --signal=TERM --kill-after=15s 300s apt-get "${ubuntu[@]}" update \
  -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 \
  -o Acquire::Retries=1 -o APT::Update::Error-Mode=any
for archive in "${archives[@]}"; do
  # apt may trust a pre-existing archive's size; require its SHA256
  # from signed repository metadata before allowing cached reuse.
  if [ -f "$archive" ] && [ ! -L "$archive" ] &&
    package="$(dpkg-deb --field "$archive" Package)" &&
    version="$(dpkg-deb --field "$archive" Version)" &&
    architecture="$(dpkg-deb --field "$archive" Architecture)" &&
    [[ "$package" =~ ^[a-z0-9][a-z0-9+.-]*$ ]] &&
    [[ "$version" =~ ^[0-9][A-Za-z0-9.+:~-]*$ ]] &&
    [[ "$architecture" =~ ^[a-z0-9][a-z0-9-]*$ ]] &&
    [ "$(basename "$archive")" = "${package}_${version//:/%3a}_${architecture}.deb" ] &&
    hashes="$(apt-cache "${ubuntu[@]}" show -- "$package=$version" 2>/dev/null | awk '/^SHA256: / { print $2 }')" &&
    [ -n "$hashes" ]; then
    actual="$(sha256sum "$archive" | cut -d ' ' -f 1)"
    if grep -Fxq "$actual" <<< "$hashes"; then
      chmod 0644 -- "$archive"
      sudo -u _apt test -r "$archive"
      printf 'Verified cached archive: %s (%s bytes)\n' "$(basename "$archive")" "$(stat -c %s "$archive")"
      continue
    fi
  fi
  # Missing, obsolete, or mismatched metadata: discard and redownload.
  rm -f -- "$archive"
done
