#!/usr/bin/env bash
# Run the snap sign-in test on Ubuntu, against the real secret-tool on its own session bus. CI's
# Integration Tests job runs it; elsewhere, run it in an Ubuntu container.
set -euo pipefail

packages=(dbus libsecret-tools python3-dbus python3-gi)
if ! dpkg -s "${packages[@]}" > /dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq --no-install-recommends "${packages[@]}"
fi

# A bus of its own: the runner's may have a password store, which the test must do without.
exec dbus-run-session -- bunx vitest run src/__tests__/integration
