#!/usr/bin/env bash
set -euo pipefail

prefix=$1
shift
mkdir -p "$RUNNER_TEMP/pali-native-android"
for attempt in 1 2 3; do
  log="$RUNNER_TEMP/pali-native-android/$prefix-$attempt.log"
  if sdkmanager "$@" 2>&1 | tee "$log"; then
    exit 0
  fi
  if (( attempt == 3 )) || ! grep -Fq 'Error reading Zip content from a SeekableByteChannel' "$log"; then
    exit 1
  fi
  sleep "$((attempt * 5))"
done
