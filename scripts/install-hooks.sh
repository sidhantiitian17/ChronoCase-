#!/usr/bin/env bash
# Installs the local pre-commit hook that runs the secret scan on staged changes.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
hook="$root/.git/hooks/pre-commit"
printf '#!/usr/bin/env bash\nexec "%s/scripts/secret-scan.sh"\n' "$root" > "$hook"
chmod +x "$hook" "$root/scripts/secret-scan.sh"
echo "pre-commit secret scan installed"
