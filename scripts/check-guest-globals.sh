#!/usr/bin/env bash
# scsynth is a guest any number of which can run in one process (clockwork's
# DspInfo::instances = DSP_INSTANCES_ANY): a guest that keeps nothing
# process-wide, so no mutable variable with static storage anywhere in its
# code. Clockwork's check (clockwork/scripts/check-guest-globals.sh) allows
# none at all; this counts what scsynth has against the budget in
# scripts/guest-globals.budget, which is 0, and fails when the count rises
# (or falls below a budget that was not lowered with it).
#
# Reads the objects of an unoptimised build: an optimised one merges file
# statics into unnamed blocks.
#
#   scripts/check-guest-globals.sh [build-dir]   (default build/native-debug)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
build="${1:-$root/build/native-debug}"
budget_file="$root/scripts/guest-globals.budget"
check="$root/clockwork/scripts/check-guest-globals.sh"
objects_dir="$build/clockwork/dsp-scsynth"
if [ ! -d "$objects_dir" ]; then
    echo "check-guest-globals: no scsynth objects under $objects_dir; build scsynth with -DCMAKE_BUILD_TYPE=Debug" >&2
    exit 2
fi
budget=$(tr -d '[:space:]' < "$budget_file")
objects=()
while IFS= read -r object; do objects+=("$object"); done < <(find "$objects_dir" -name '*.o' | sort)
if [ "${#objects[@]}" -eq 0 ]; then
    echo "check-guest-globals: found no objects under $objects_dir" >&2
    exit 2
fi
out=$(mktemp)
err=$(mktemp)
report=$(mktemp)
trap 'rm -f "$out" "$err" "$report"' EXIT
# All the objects in one run. The checker exits 0 when it finds no statics and
# 1 when it finds some, and prints "canary caught" once it has shown that it
# reads what it should. Anything else means it did not read the objects, and
# a count of 0 would mean nothing. (Until 29 Nov 2026 this ran it with stderr
# discarded and its exit ignored, and a checker that could not run at all
# reported 0 statics and passed.)
#
# check-globals prints its results on stdout and its errors on stderr. cargo,
# which builds and runs it, prints its own warnings on stderr too, and their
# lines start with spaces like a static's. So read the statics from stdout
# only, and show stderr when the checker fails.
status=0
"$check" "${objects[@]}" > "$out" 2> "$err" || status=$?
if [ "$status" -gt 1 ] || ! grep -q 'canary caught' "$out"; then
    echo "check-guest-globals: the checker did not read the objects (exit $status):" >&2
    cat "$out" "$err" >&2
    exit 2
fi
grep 'canary caught' "$out"
# Each static is a line "  <name> (<section>): <why>"; grep exits 1 when there are none.
{ grep '^  ' "$out" || [ $? -eq 1 ]; } | sed 's/: a guest that says.*//' > "$report"
count=$(wc -l < "$report" | tr -d ' ')
echo "check-guest-globals: read ${#objects[@]} scsynth objects; $count mutable statics, budget $budget"
if [ "$count" -gt "$budget" ]; then
    echo "  above the budget: a guest that will say DSP_INSTANCES_ANY keeps nothing process-wide" >&2
    sort "$report" >&2
    exit 1
fi
if [ "$count" -lt "$budget" ]; then
    echo "  below the budget: lower scripts/guest-globals.budget to $count so this slice is recorded" >&2
    exit 1
fi
