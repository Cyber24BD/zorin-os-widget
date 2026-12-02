#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
uuid='zorin-desktop-widgets@abid.local'
source="$(readlink -f "${root}/extension")"
dest_dir="${XDG_DATA_HOME:-${HOME}/.local/share}/gnome-shell/extensions"
dest="${dest_dir}/${uuid}"

if [[ -e "${dest}" || -L "${dest}" ]]; then
    current="$(readlink -f "${dest}" 2>/dev/null || true)"
    if [[ "${current}" != "${source}" ]]; then
        printf 'Refusing to replace existing extension at %s.\n' "${dest}" >&2
        printf 'Remove it manually if you want to switch to the source link.\n' >&2
        exit 1
    fi
fi

glib-compile-schemas --strict "${root}/extension/schemas"
mkdir -p "${dest_dir}"
ln -sfn "${root}/extension" "${dest}"

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions enable "${uuid}"
fi

printf 'Linked %s -> %s\n' "${dest}" "${source}"
printf 'Log out and back in to load the extension code.\n'
