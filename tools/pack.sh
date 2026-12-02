#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${root}/dist"
mkdir -p "${out}"
cd "${root}/extension"
glib-compile-schemas --strict schemas
gnome-extensions pack --force \
  --extra-source=compat \
  --extra-source=core \
  --extra-source=host \
  --extra-source=providers \
  --extra-source=ui \
  --extra-source=widgets \
  --schema=schemas/org.gnome.shell.extensions.zorin-desktop-widgets.gschema.xml \
  --out-dir="${out}" \
  .
zip -q -u "${out}/zorin-desktop-widgets@abid.local.shell-extension.zip" \
  schemas/gschemas.compiled
printf "Built %s\n" "${out}/zorin-desktop-widgets@abid.local.shell-extension.zip"
