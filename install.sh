#!/usr/bin/env bash
set -euo pipefail

VERSION="0.4.60"
ASSET="agent-hub-${VERSION}-linux-x86_64.tar.gz"
SHA256="d52efe97ca95894fa6b5ef5af8f378dcde92095db38b30aafde580bb72e33333"
MEMBER="agent-hub-${VERSION}-linux-x86_64/bin/agent-hub"
URL="https://github.com/DKotsyuba/agent-hub/releases/download/v${VERSION}/${ASSET}"

stage=""
die() { printf 'install.sh: %s\n' "$1" >&2; exit 1; }
cleanup() { [[ -z "$stage" ]] || rm -rf -- "$stage"; }

main() {
  umask 077
  [[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || die "unsupported platform (Linux x86_64 only)"
  [[ -n "${HOME:-}" && "$HOME" == /* && -d "$HOME" ]] || die "HOME must be an existing absolute directory"

  local local_dir="${HOME%/}/.local"
  local bin_dir="$local_dir/bin"
  local dest="$bin_dir/agent-hub"
  [[ ! -L "$local_dir" && ( ! -e "$local_dir" || -d "$local_dir" ) ]] || die "unsafe path: $local_dir"
  [[ ! -L "$bin_dir" && ( ! -e "$bin_dir" || -d "$bin_dir" ) ]] || die "unsafe path: $bin_dir"
  [[ ! -L "$dest" && ( ! -e "$dest" || ( -f "$dest" && -x "$dest" ) ) ]] || die "refusing to overwrite: $dest"

  mkdir -p -- "$bin_dir"
  trap cleanup EXIT
  trap 'exit 130' INT; trap 'exit 143' TERM
  stage="$(mktemp -d -- "$bin_dir/.agent-hub.XXXXXX")"

  curl --disable -fsSL --proto '=https' --tlsv1.2 -o "$stage/$ASSET" -- "$URL"
  local sum
  sum="$(sha256sum < "$stage/$ASSET")"
  [[ "${sum%% *}" == "$SHA256" ]] || die "SHA-256 mismatch for $ASSET"

  tar -xOzf "$stage/$ASSET" -- "$MEMBER" > "$stage/agent-hub"
  [[ -s "$stage/agent-hub" ]] || die "missing archive member: $MEMBER"
  chmod 0755 -- "$stage/agent-hub"

  if ! ln -T -- "$stage/agent-hub" "$dest" 2>/dev/null; then
    [[ ! -L "$dest" && -f "$dest" && -x "$dest" ]] && cmp -s -- "$stage/agent-hub" "$dest" || die "refusing to overwrite: $dest"
  fi

  printf 'Installed agent-hub %s to %s\n' "$VERSION" "$dest"
  case ":${PATH:-}:" in *":$bin_dir:"*) ;; *) printf 'Add %s to PATH or run %s directly.\n' "$bin_dir" "$dest" ;; esac
}

main "$@"
