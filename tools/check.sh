#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
zip="${root}/dist/zorin-desktop-widgets@abid.local.shell-extension.zip"

printf 'Checking GSettings schema...\n'
glib-compile-schemas --strict --dry-run "${root}/extension/schemas"

printf 'Checking JavaScript syntax...\n'
gjs -m "${root}/tools/check-syntax.mjs" "${root}/extension"

printf 'Running provider tests...\n'
gjs -m "${root}/tests/networkUsage.test.js"
gjs -m "${root}/tests/powerActions.test.js"
gjs -m "${root}/tests/clipboard.test.js"

if [[ -f "${zip}" ]]; then
    printf 'Checking packaged payload...\n'
    packaged=0
    while IFS= read -r entry; do
        [[ -z "${entry}" || "${entry}" == */ ]] && continue
        [[ "${entry}" == "schemas/gschemas.compiled" ]] && continue
        if ! cmp -s <(unzip -p "${zip}" "${entry}") "${root}/extension/${entry}"; then
            printf 'Mismatch between package and source: %s\n' "${entry}" >&2
            exit 1
        fi
        packaged=$((packaged + 1))
    done < <(unzip -Z1 "${zip}")
    printf 'package OK: %d entries match source\n' "${packaged}"
else
    printf 'Package not found; skipped package check.\n'
fi

printf 'All checks passed.\n'