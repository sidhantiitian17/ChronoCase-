#!/usr/bin/env bash
# Secret scan for ChronoCase. Fails if added lines look like a credential.
#   scripts/secret-scan.sh            -> scans staged changes (pre-commit hook)
#   scripts/secret-scan.sh A..B       -> scans the commits in a range (CI, before push)
# Uses gitleaks when it is installed, and always runs the pattern check below.
set -euo pipefail
range="${1:-}"
if [ -n "$range" ]; then diff_cmd=(git diff --no-color -U0 "$range"); else diff_cmd=(git diff --cached --no-color -U0); fi

if command -v gitleaks >/dev/null 2>&1; then
  if [ -n "$range" ]; then gitleaks git --no-banner --log-opts="$range" .; else gitleaks git --no-banner --staged .; fi
fi

# Added lines only, skipping lockfiles. Placeholders like <set-locally> or ${VAR} are allowed.
added="$("${diff_cmd[@]}" -- . ':(exclude)*package-lock.json' ':(exclude)*.lock' | grep -E '^\+[^+]' || true)"
patterns=(
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'AKIA[0-9A-Z]{16}'
  'gh[pousr]_[A-Za-z0-9]{30,}'
  'github_pat_[A-Za-z0-9_]{30,}'
  'xox[abposr]-[A-Za-z0-9-]{10,}'
  'AIza[0-9A-Za-z_-]{30,}'
  'ya29\.[0-9A-Za-z_-]{20,}'
  'sk-[A-Za-z0-9]{20,}'
  '[a-z][a-z0-9+.-]*://[^/:@ <>${}"'"'"']+:[^@ <>${}"'"'"']+@'
  '(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|jwt[_-]?secret)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?[^[:space:]"'"'"'<$]{6,}'
)
hits=""
for p in "${patterns[@]}"; do
  m="$(printf '%s\n' "$added" | grep -inE -- "$p" | grep -viE 'process\.env|randomBytes|<[a-z: -]+>|\$\{|example\.(com|org)' || true)"
  [ -n "$m" ] && hits+="$m"$'\n'
done
if [ -n "$hits" ]; then
  echo "secret-scan: possible credential in added lines. Move it to a gitignored .env and use a placeholder:" >&2
  printf '%s' "$hits" | cut -c1-160 >&2
  exit 1
fi
echo "secret-scan: clean${range:+ ($range)}"
