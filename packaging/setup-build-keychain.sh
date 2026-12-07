#!/bin/bash
# One-time, AT THE MAC (in Terminal, not over SSH): a keychain the release build
# can unlock by itself, so `npm run package:mac:signed` also works over SSH from
# the PC (docs/RELEASING.md).
#
# Why: over SSH the login keychain is locked ("User interaction is not allowed"),
# so codesign fails with errSecInternalComponent and the notarization password
# cannot be read. This keychain holds copies of the two things the build needs,
# and its password lives in a file only this account can read:
#   - the Developer ID Application identity (certificate + private key), exported
#     from the login keychain. macOS asks you to allow that, once per key.
#   - BOOKFORGE_NOTARIZE_ASP, the app-specific password notarization uses.
#
# Run it again after replacing the app-specific password (appleid.apple.com),
# or after renewing the Developer ID certificate: it copies both again.
set -euo pipefail

KC="$HOME/Library/Keychains/bookforge-build.keychain-db"
PASSFILE="$HOME/.config/bookforge/build-keychain.pass"
LOGIN="$HOME/Library/Keychains/login.keychain-db"
SERVICE=BOOKFORGE_NOTARIZE_ASP
TEAM=N7V7AT6CZ9

if [ -n "${SSH_CONNECTION:-}" ]; then
  echo "Run this in Terminal at the Mac: it copies from the login keychain, which is locked over SSH." >&2
  exit 1
fi

mkdir -p "$(dirname "$PASSFILE")"
chmod 700 "$(dirname "$PASSFILE")"
if [ ! -s "$PASSFILE" ]; then
  (umask 077; openssl rand -base64 32 > "$PASSFILE")
fi
KCPASS="$(cat "$PASSFILE")"

if [ ! -f "$KC" ]; then
  security create-keychain -p "$KCPASS" "$KC"
  echo "Created $KC"
fi
security unlock-keychain -p "$KCPASS" "$KC"
# Locks itself again after two idle hours, and on sleep.
security set-keychain-settings -t 7200 -l "$KC"

echo "Copying the signing identities from the login keychain (allow each prompt)..."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
P12PASS="$(openssl rand -base64 24)"
security export -k "$LOGIN" -t identities -f pkcs12 -P "$P12PASS" -o "$TMP/identities.p12"
security import "$TMP/identities.p12" -k "$KC" -P "$P12PASS" -T /usr/bin/codesign -T /usr/bin/productsign -T /usr/bin/security >/dev/null || true
# Lets codesign use the keys without a prompt once the keychain is unlocked.
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KCPASS" "$KC" >/dev/null

echo "Copying the notarization password..."
ACCT="$(security find-generic-password -s "$SERVICE" "$LOGIN" | sed -n 's/.*"acct"<blob>="\(.*\)"/\1/p')"
ASP="$(security find-generic-password -s "$SERVICE" -w "$LOGIN")"
security add-generic-password -U -a "$ACCT" -s "$SERVICE" -w "$ASP" -T /usr/bin/security "$KC"
unset ASP

# On the search list, after the login keychain, so electron-builder finds the identity.
CURRENT="$(security list-keychains -d user | tr -d '"' | sed 's/^ *//' | grep -v 'bookforge-build' || true)"
# shellcheck disable=SC2086
security list-keychains -d user -s $CURRENT "$KC"

if security find-identity -v -p codesigning "$KC" | grep -q "Developer ID Application: .*($TEAM)"; then
  echo "Done. The build keychain holds the Developer ID identity and the notarization password."
  echo "Test over SSH from the PC: npm run package:mac:signed"
else
  echo "The Developer ID Application identity for team $TEAM did not arrive in $KC." >&2
  exit 1
fi
