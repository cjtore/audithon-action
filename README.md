# Audithon Quality Gate — GitHub Action

Audit a **preview deploy** (Vercel, Netlify, Cloudflare or your own environment) with
[Audithon](https://audithon.dev) and publish a **GitHub Check Run** plus a PR comment with the
runtime evidence: score, pillar breakdown, top findings, blocking reasons and a deep link to the
audit in the console.

This repository is the public distribution of the action used by the private Audithon app.
It contains only the action runner (it calls the Audithon API with your API key); it does not
include the Audithon backend.

## Usage

```yaml
name: Audithon PR preview
on: pull_request

permissions:
  contents: read
  checks: write
  pull-requests: write

jobs:
  preview:
    runs-on: ubuntu-latest
    outputs:
      url: ${{ steps.deploy.outputs.url }}
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
      - id: deploy
        run: |
          URL=$(npx vercel deploy --prebuilt --token=${{ secrets.VERCEL_TOKEN }})
          echo "url=$URL" >> "$GITHUB_OUTPUT"

  audithon:
    needs: preview
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cjtore/audithon-action@v1
        with:
          api-key: ${{ secrets.AUDITHON_API_KEY }}
          target-url: ${{ needs.preview.outputs.url }}
          min-score: '75'
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

If your platform (Vercel/Netlify/Cloudflare) creates the preview deployment with its Git
integration, use the `deployment_status` event instead and audit
`${{ github.event.deployment_status.environment_url }}`:

```yaml
on: deployment_status
# ...
      - uses: cjtore/audithon-action@v1
        with:
          api-key: ${{ secrets.AUDITHON_API_KEY }}
          target-url: ${{ github.event.deployment_status.environment_url }}
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

Requirements:

1. API key from **Account Settings → CI/CD → API Keys**.
2. Repository secret `AUDITHON_API_KEY`.
3. **Settings → Actions → General → Workflow permissions**: *Read and write* (or an org policy
   allowing `checks: write` and `pull-requests: write`).
4. A preview URL reachable by Audithon (disable deployment protection/password on previews).

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `api-key` | yes | — | Audithon API key (`aud_...`). |
| `target-url` | one of | — | Preview deploy URL to audit. |
| `audit-id` | one of | — | Existing audit id (takes precedence over `target-url`). |
| `min-score` | no | `75` | Minimum global Audithon Score. |
| `fail-on-secret-leak` | no | `true` | Block on exposed secrets. |
| `fail-on-denial-of-wallet` | no | `true` | Block on Denial-of-Wallet exposure. |
| `fail-on-performance-regression` | no | `true` | Block on severe performance regressions. |
| `wait-seconds` | no | `90` | Audit wait budget. |
| `audithon-url` | no | `https://audithon.dev` | Audithon base URL. |
| `github-token` | no | — | Token with `checks:write` and `pull-requests:write`. |
| `check-name` | no | `Audithon Quality Gate` | Check Run name. |
| `comment-mode` | no | `auto` | `auto`, `true` or `false`. |

## Outputs

`audit-id`, `score`, `passed`, `findings`, `critical`, `high`, `console-url`, `report-url`,
`preview-url`.

## Notes

- Read-only: the action audits public responses. It never deploys or mutates your app.
- It only works on apps you own or are authorized to audit.
- Fork PRs do not receive repository secrets; run it on same-repository branches.
- A WAF/bot challenge page is reported as a high-severity posture finding, so you notice the
  audit measured the challenge instead of the app.

MIT licensed. See `LICENSE`.
