#!/usr/bin/env bash
# Helper for .github/workflows/codex-autofix.yml. No AI runs here: every decision in this
# file is a fixed rule, so the job that holds the push token never depends on model output
# except for the patch and the list of thread ids, which are both checked below.
#
#   codex-autofix.sh gate     reads the PR, decides: none | fix | needs-human
#   codex-autofix.sh publish  checks and pushes the fix, resolves threads, asks Codex again
#
# Needs: gh, jq, git. Gate finds the PR from HEAD_REF and SIGNAL_SHA; publish uses PR.
set -euo pipefail

CODEX_LOGIN="chatgpt-codex-connector"
MAX_ROUNDS="${MAX_ROUNDS:-3}"
ROUND_MARKER="<!-- codex-autofix-round -->"
STOP_LABEL="needs-human"

# Paths the autofix never edits. A Codex finding on one of them stops the loop for a person,
# and a patch that touches one is refused. Keep in step with .github/CODEOWNERS.
AGENT_RE='(^|/)(\.claude|\.codex|\.agents)(/|$)|(^|/)(\.mcp\.json|claude\.md|claude\.local\.md|agents\.md|agents\.override\.md)$'
PROTECTED_RE='(^|/)(packages/runner|\.github|\.claude|\.claude-pr|\.codex|\.agents|tools/checks)(/|$)|(^|/)(\.mcp\.json|agents\.md|agents\.override\.md|claude\.md|claude\.local\.md|codeowners|\.gitattributes|\.gitmodules|vitest\.config\.[^/]+|vite\.config\.[^/]+|tsconfig[^/]*\.json|biome\.jsonc?|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc)$'

out() { printf '%s=%s\n' "$1" "$(printf '%s' "$2" | tr '\r\n' '  ')" >>"${GITHUB_OUTPUT:-/dev/stdout}"; }

read_pr() {
  gh api graphql -F owner="${REPO%/*}" -F name="${REPO#*/}" -F number="$PR" -f query='
    query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          state headRefName headRefOid baseRefName
          # GitHub permits at most 100 labels on a pull request.
          labels(first: 100) { nodes { name } }
          reviewThreads(first: 100) {
            pageInfo { hasNextPage }
            nodes {
              id isResolved isOutdated path line
              comments(first: 20) { nodes { author { login __typename } body } }
            }
          }
        }
      }
    }'
}

# Rounds done: the workflow's own "@codex review" comments, counted over every page. A copy
# posted by someone else can only stop the loop early, never let it run longer.
count_rounds() {
  ROUND_PREFIX="@codex review

$ROUND_MARKER" gh api "repos/$REPO/issues/$PR/comments" --paginate \
    --jq '[.[] | select(.body | startswith(env.ROUND_PREFIX))] | length' | jq -s 'add // 0'
}

# Paths in the staged change, raw from git (NUL-separated, never quoted), that are protected.
staged_protected() {
  git diff --cached --name-only -z --no-renames |
    jq -Rrs --arg re "$PROTECTED_RE" 'split("\u0000") | map(select(length > 0))
      | map(select(test($re; "i") or test("\n")) | gsub("[\r\n]"; " ")) | join(", ")'
}

select_threads() {
  local pr='.data.repository.pullRequest'
  # Unresolved threads that Codex started. Resolved ones and other people's are left alone.
  jq --arg login "$CODEX_LOGIN" "[$pr.reviewThreads.nodes[]
      | select((.isResolved | not) and (.isOutdated | not))
      | select((.comments.nodes[0].author.login == \$login and .comments.nodes[0].author.__typename == \"Bot\"))
      | {id, path, line, isOutdated, comments: [.comments.nodes[] | select(.author.login == \$login and .author.__typename == \"Bot\") | {author: .author.login, body}]}]" \
    "$1" >"$WORK/threads.json"

}

gate() {
  local pulls pull_count signal_ok
  signal_ok=$(gh api "repos/$REPO/actions/runs/$SIGNAL_RUN_ID/jobs?per_page=100" --paginate --slurp |
    jq '[.[].jobs[] | select(.name == "signal" and .conclusion == "success")] | length == 1')
  if [ "$signal_ok" != "true" ]; then
    out action none; out reason "The signal job did not succeed."
    return
  fi
  pulls=$(gh api "repos/$REPO/pulls" --method GET -f state=open -f base="$DEFAULT_BRANCH" -f head="${REPO%/*}:$HEAD_REF" -f per_page=100)
  pull_count=$(printf '%s\n' "$pulls" | jq -ser 'if length == 1 and (.[0] | type) == "array" then .[0] | length else error("invalid PR list") end')
  if [ "$pull_count" -ne 1 ]; then
    out action none; out reason "The branch does not have exactly one open pull request."
    return
  fi
  PR=$(printf '%s' "$pulls" | jq -r '.[0].number')
  out pr "$PR"
  read_pr >"$WORK/pr.json"
  local pr='.data.repository.pullRequest'

  select_threads "$WORK/pr.json"

  local state head_ref head_sha has_label count rounds protected more
  state=$(jq -r "$pr.state" "$WORK/pr.json")
  head_ref=$(jq -r "$pr.headRefName" "$WORK/pr.json")
  head_sha=$(jq -r "$pr.headRefOid" "$WORK/pr.json")
  has_label=$(jq --arg l "$STOP_LABEL" "[$pr.labels.nodes[].name] | index(\$l) != null" "$WORK/pr.json")
  count=$(jq 'length' "$WORK/threads.json")
  more=$(jq "$pr.reviewThreads.pageInfo.hasNextPage" "$WORK/pr.json")
  rounds=$(count_rounds)
  protected=$(jq -r --arg re "$PROTECTED_RE" '[.[] | select(.path | test($re; "i")) | .path] | unique | join(", ")' \
    "$WORK/threads.json")

  out head_ref "$head_ref"
  out head_sha "$head_sha"
  out count "$count"

  if [ "$state" != "OPEN" ] || [ "$(jq -r "$pr.baseRefName" "$WORK/pr.json")" != "$DEFAULT_BRANCH" ]; then
    out action none; out reason "The pull request is not open."
  elif [ "$head_ref" != "$HEAD_REF" ] || [ "$head_sha" != "$SIGNAL_SHA" ]; then
    out action none; out reason "The pull request head changed since the review signal."
  elif [ "$has_label" = "true" ]; then
    out action none; out reason "The pull request already has the $STOP_LABEL label."
  elif [ "$more" = "true" ]; then
    out action needs-human; out reason "The pull request has more than 100 review threads; autofix reads at most 100."
  else
    local files file_count details expected agent_files
    files=$(gh api "repos/$REPO/pulls/$PR/files?per_page=100" --paginate --slurp)
    file_count=$(printf '%s' "$files" | jq '[.[][]] | length')
    details=$(gh api "repos/$REPO/pulls/$PR")
    expected=$(printf '%s' "$details" | jq -er '.changed_files | numbers')
    agent_files=$(printf '%s' "$files" | jq -r --arg re "$AGENT_RE"       '[.[][] | .filename, .previous_filename // empty | select(test($re; "i"))] | unique | join(", ")')
    if [ "$(printf '%s' "$details" | jq -r '.head.sha')" != "$head_sha" ]; then
      out action none; out reason "The pull request head changed while checking its files."
    elif [ "$file_count" -ne "$expected" ]; then
      out action needs-human; out reason "The pull request file list is incomplete."
    elif [ -n "$agent_files" ]; then
      out action needs-human; out reason "The pull request changes agent instructions or settings ($agent_files)."
    elif [ "$count" -eq 0 ]; then
    out action none; out reason "No unresolved Codex threads."
  elif [ -n "$protected" ]; then
    out action needs-human
    out reason "Codex found issues in protected paths ($protected). Those are never fixed automatically."
  elif [ "$rounds" -ge "$MAX_ROUNDS" ]; then
    out action needs-human
    out reason "Codex still has $count unresolved finding(s) after $rounds autofix rounds (limit $MAX_ROUNDS)."
  else
    out action fix; out round "$((rounds + 1))"; out reason "Fixing $count Codex finding(s)."
    fi
  fi
}

gql_thread() {
  # $1 mutation, then -f/-F arguments
  local q=$1; shift
  gh api graphql -f query="$q" "$@" >/dev/null
}

publish() {
  # The fix artifact is isolated in $FIX_DIR; the fresh PR and selected threads stay in $WORK.
  local stop=""

  # Read the pull request again: the owner may have stopped it, or pushed, while Claude worked.
  read_pr >"$WORK/pr-now.json"
  local now='.data.repository.pullRequest'
  if [ "$HEAD_REF" = "$DEFAULT_BRANCH" ]; then
    out outcome needs-human; out reason "The pull request's branch is the default branch; autofix never pushes there."
    return
  elif [ "$(jq -r "$now.state" "$WORK/pr-now.json")" != "OPEN" ] ||
    [ "$(jq --arg l "$STOP_LABEL" "[$now.labels.nodes[].name] | index(\$l) != null" "$WORK/pr-now.json")" = "true" ]; then
    out outcome none; out reason "The pull request was closed or stopped while the autofix ran."
    return
  elif [ "$(git rev-parse HEAD)" != "$HEAD_SHA" ] || [ "$(jq -r "$now.headRefOid" "$WORK/pr-now.json")" != "$HEAD_SHA" ]; then
    out outcome none
    out reason "The branch changed while the autofix ran, so the fix was not pushed."
    return
  fi

  if [ "$(jq -r "$now.baseRefName" "$WORK/pr-now.json")" != "$DEFAULT_BRANCH" ] ||
    [ "$(jq -r "$now.headRefName" "$WORK/pr-now.json")" != "$HEAD_REF" ] ||
    [ "$(jq -r "$now.reviewThreads.pageInfo.hasNextPage" "$WORK/pr-now.json")" != "false" ]; then
    out outcome needs-human; out reason "The pull request changed while the autofix ran."
    return
  fi
  select_threads "$WORK/pr-now.json"
  # Only ids that the fresh PR read selected count; anything else in Claude's answer is ignored.
  jq -n --slurpfile t "$WORK/threads.json" --slurpfile r "$FIX_DIR/result.json" '
      ($t[0] | map(.id)) as $ids
      | [($r[0].threads // [])[] | select(.id as $id | $ids | index($id))]
      | group_by(.id) | map(select(length == 1) | .[0])' >"$WORK/answers.json"
  local fixed not_fixed unanswered
  fixed=$(jq -r '[.[] | select(.status == "fixed") | .id] | unique | .[]' "$WORK/answers.json")
  not_fixed=$(jq -r '[.[] | select(.status != "fixed") | .id] | unique | .[]' "$WORK/answers.json")
  unanswered=$(jq -n --slurpfile t "$WORK/threads.json" --slurpfile a "$WORK/answers.json" \
    '[$t[0][].id] - [$a[0][].id] | length')

  local changed=0
  if [ -s "$FIX_DIR/autofix.patch" ] && [ -n "$fixed" ]; then
    local bad
    git apply --index "$FIX_DIR/autofix.patch"
    # Fails closed: if the check itself fails, set -e stops the job before anything is pushed.
    bad=$(staged_protected)
    if git diff --cached --raw --no-renames | grep -E '^:([0-9]{6} )?(120000|160000) |^:(120000|160000) ' >/dev/null; then
      bad="${bad:+$bad, }symbolic link or submodule"
    fi
    if [ -n "$bad" ]; then
      git reset -q --hard
      out outcome needs-human
      out reason "The fix touched protected paths ($bad), so it was not pushed."
      return
    fi
    git -c user.name="github-actions[bot]" \
      -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
      commit -q -m "Fix Codex review findings (autofix round $ROUND)" \
      -m "Assisted-by: Claude Code (codex-autofix workflow)"
    git push -q origin "HEAD:refs/heads/$HEAD_REF"
    out pushed_sha "$(git rev-parse HEAD)"
    changed=1
  fi

  if [ "$changed" -eq 1 ]; then
    for id in $fixed; do
      gql_thread 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -f id="$id"
    done
  elif [ -n "$fixed" ]; then
    stop="Claude reported fixes but changed no files."
  fi

  for id in $not_fixed; do
    local note
    note=$(jq -r --arg id "$id" 'map(select(.id == $id))[0].note // "" | gsub("@"; "(at)") | .[0:1000]' "$WORK/answers.json")
    gql_thread 'mutation($id: ID!, $body: String!) {
        addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $id, body: $body}) { comment { id } } }' \
      -f id="$id" -f body="Autofix left this open for a person: $note"
  done

  if [ -n "$not_fixed" ] && [ -z "$stop" ]; then
    stop="Autofix could not fix $(echo "$not_fixed" | wc -w | tr -d ' ') finding(s); see the replies on those threads."
  elif [ "$unanswered" -gt 0 ] && [ -z "$stop" ]; then
    stop="Autofix gave no answer for $unanswered finding(s)."
  fi

  if [ -n "$stop" ]; then
    out outcome needs-human; out reason "$stop"
    return
  fi

  gh pr comment "$PR" --repo "$REPO" --body "@codex review

$ROUND_MARKER
Autofix round $ROUND of $MAX_ROUNDS fixed $(echo "$fixed" | wc -w | tr -d ' ') finding(s) in $(git rev-parse --short HEAD)."
  out outcome rereview; out reason "Asked Codex to review again."
}

case "${1:-}" in
  gate) gate ;;
  publish) publish ;;
  *) echo "usage: $0 gate|publish" >&2; exit 2 ;;
esac
