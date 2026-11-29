#!/usr/bin/env node
/**
 * Audithon GitHub Action runner (E11 fase 1) — sin dependencias.
 *
 * Audita el preview deploy del PR (o un auditId existente), evalúa la Quality Gate y publica:
 *  - un GitHub Check Run con score, pilares, findings top y links;
 *  - un comentario en el PR (se actualiza si ya existe uno de Audithon);
 *  - outputs para pasos posteriores.
 *
 * Env (mapeados desde action.yml):
 *  INPUT_API_KEY, INPUT_TARGET_URL, INPUT_AUDIT_ID, INPUT_MIN_SCORE, INPUT_FAIL_SECRET,
 *  INPUT_FAIL_DOW, INPUT_FAIL_PERF, INPUT_WAIT, INPUT_BASE_URL, INPUT_CHECK_NAME,
 *  INPUT_COMMENT_MODE, INPUT_GITHUB_TOKEN.
 *  GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_SHA, GITHUB_OUTPUT.
 */

import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const baseUrl = (env.INPUT_BASE_URL || 'https://audithon.dev').replace(/\/+$/, '');
const apiBase = `${baseUrl}/api/v1`;
const apiKey = env.INPUT_API_KEY || '';
const consoleBase = env.AUDITHON_CONSOLE_URL || `${baseUrl}/console`;
const checkName = env.INPUT_CHECK_NAME || 'Audithon Quality Gate';
const commentMode = (env.INPUT_COMMENT_MODE || 'auto').toLowerCase(); // auto | true | false
const token = env.INPUT_GITHUB_TOKEN || env.GITHUB_TOKEN || '';
const githubApi = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const repository = env.GITHUB_REPOSITORY || '';
const minScore = Number(env.INPUT_MIN_SCORE ?? 75);
const waitSeconds = Number(env.INPUT_WAIT ?? 90);

const outputs = {};
function setOutput(name, value) {
  outputs[name] = String(value ?? '');
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, `${name}=${String(value ?? '')}\n`);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function audithon(pathname, init = {}) {
  const response = await fetch(`${apiBase}${pathname}`, {
    ...init,
    headers: {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, ok: response.ok, body };
}

async function runAudit() {
  if (env.INPUT_AUDIT_ID) {
    const existing = await audithon(`/audits/${env.INPUT_AUDIT_ID}`);
    if (!existing.body) throw new Error(`Unable to load audit ${env.INPUT_AUDIT_ID}`);
    return existing.body;
  }
  if (!env.INPUT_TARGET_URL) {
    throw new Error('Either target-url (preview deploy URL) or audit-id is required.');
  }

  const payload = {
    url: env.INPUT_TARGET_URL,
    authorizationConfirmed: true,
    waitSeconds,
  };
  const initial = await audithon(`/audits?wait=${waitSeconds}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (initial.status !== 200 && initial.status !== 202) {
    throw new Error(initial.body?.message ?? `Audit request failed (${initial.status})`);
  }
  if (initial.body?.status === 'completed' || initial.body?.status === 'failed') {
    return initial.body;
  }

  const auditId = initial.body?.auditId;
  if (!auditId) throw new Error('Audithon did not return an auditId.');
  const deadline = Date.now() + waitSeconds * 1000;
  while (Date.now() < deadline) {
    const current = await audithon(`/audits/${auditId}`);
    if (current.body?.status === 'completed' || current.body?.status === 'failed') {
      return current.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`Audit ${auditId} did not finish within ${waitSeconds}s.`);
}

async function evaluateGate(auditId) {
  const gate = await audithon('/gates/evaluate', {
    method: 'POST',
    body: JSON.stringify({
      auditId,
      minScoreThreshold: minScore,
      failOnSecretLeak: env.INPUT_FAIL_SECRET !== 'false',
      failOnDenialOfWallet: env.INPUT_FAIL_DOW !== 'false',
      failOnSeverePerformanceRegression: env.INPUT_FAIL_PERF !== 'false',
    }),
  });
  if (!gate.ok || !gate.body) {
    throw new Error(gate.body?.message ?? `Gate request failed (${gate.status})`);
  }
  return gate.body;
}

function severityIcon(severity) {
  return severity === 'critical' ? '🔴' : severity === 'high' ? '🟠' : severity === 'medium' ? '🟡' : '⚪';
}

function buildSummary(record, gate, auditId) {
  const score = record.scoreBreakdown?.global;
  const findings = record.findings ?? [];
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    if (counts[finding.severity] !== undefined) counts[finding.severity] += 1;
  }
  const pillars = record.scoreBreakdown
    ? [
        ['Performance', record.scoreBreakdown.performance],
        ['Security', record.scoreBreakdown.security],
        ['Code Quality', record.scoreBreakdown.codeQuality],
        ['UX & Auth', record.scoreBreakdown.uxAndAuth],
        ['FinOps', record.scoreBreakdown.finOpsAndScaling],
      ]
    : [];
  const top = [...findings]
    .sort((a, b) => {
      const rank = { critical: 0, high: 1, medium: 2, low: 3 };
      return rank[a.severity] - rank[b.severity];
    })
    .slice(0, 6);

  const consoleUrl = `${consoleBase}?audit=${encodeURIComponent(auditId)}`;
  const apiUrl = `${apiBase}/audits/${encodeURIComponent(auditId)}`;
  const reportUrl = `${apiBase}/audits/${encodeURIComponent(auditId)}/report.md`;

  const lines = [];
  lines.push(
    `${gate.passed ? '✅' : '❌'} **Audithon Quality Gate ${gate.passed ? 'passed' : 'failed'}** — score **${score ?? 'n/a'}/100** (min ${minScore})`
  );
  lines.push('');
  if (pillars.length > 0) {
    lines.push('| Pillar | Score |');
    lines.push('| --- | --- |');
    for (const [label, value] of pillars) lines.push(`| ${label} | ${value}/100 |`);
    lines.push('');
  }
  lines.push(
    `**Findings:** ${findings.length} · ${counts.critical} critical / ${counts.high} high / ${counts.medium} medium / ${counts.low} low`
  );
  if ((gate.blockingReasons ?? []).length > 0) {
    lines.push('');
    lines.push('**Blocking reasons:**');
    for (const reason of gate.blockingReasons) lines.push(`- ${reason}`);
  }
  if (top.length > 0) {
    lines.push('');
    lines.push('<details><summary>Top findings</summary>');
    lines.push('');
    for (const finding of top) {
      lines.push(
        `- ${severityIcon(finding.severity)} **${finding.title}** (\`${finding.ruleId}\`${finding.route ? ` · ${finding.route}` : ''})`
      );
    }
    lines.push('');
    lines.push('</details>');
  }
  lines.push('');
  lines.push(`[Open in Audithon console](${consoleUrl}) · [Audit JSON](${apiUrl}) · [Markdown report (Pro)](${reportUrl})`);
  lines.push('');
  lines.push(`_Preview URL: ${record.url}_`);
  return lines.join('\n');
}

function prContext() {
  const event = env.GITHUB_EVENT_PATH ? readJson(env.GITHUB_EVENT_PATH) : null;
  const pr = event?.pull_request;
  const deployment = event?.deployment_status?.deployment ?? event?.deployment;
  const deploymentPr =
    deployment?.payload?.pull_request ?? deployment?.payload?.pullRequest ?? null;
  return {
    number: pr?.number ?? deploymentPr?.number ?? null,
    headSha: pr?.head?.sha ?? deployment?.sha ?? env.GITHUB_SHA ?? null,
    baseBranch: pr?.base?.ref ?? deployment?.ref ?? null,
  };
}

async function github(pathname, init = {}) {
  const response = await fetch(`${githubApi}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, ok: response.ok, body };
}

async function publishCheckRun(record, gate, auditId) {
  if (!token || !repository) return;
  const { headSha } = prContext();
  if (!headSha) return;
  const summary = buildSummary(record, gate, auditId);
  const result = await github(`/repos/${repository}/check-runs`, {
    method: 'POST',
    body: JSON.stringify({
      name: checkName,
      head_sha: headSha,
      status: 'completed',
      conclusion: gate.passed ? 'success' : 'failure',
      completed_at: new Date().toISOString(),
      output: {
        title: gate.passed
          ? `Audithon: passed · ${record.scoreBreakdown?.global ?? 'n/a'}/100`
          : `Audithon: failed · ${record.scoreBreakdown?.global ?? 'n/a'}/100`,
        summary,
        text: summary,
      },
    }),
  });
  if (!result.ok) {
    console.log(`::warning::Could not publish the GitHub Check Run (${result.status}).`);
  }
}

async function publishPrComment(record, gate, auditId) {
  if (commentMode === 'false' || !token || !repository) return;
  let { number, headSha } = prContext();
  if (!number && headSha) {
    // Vercel/Netlify crean deployments sin pull_request en el payload: buscar el PR por SHA.
    const pulls = await github(`/repos/${repository}/commits/${headSha}/pulls`);
    if (Array.isArray(pulls.body) && pulls.body.length > 0) {
      number = pulls.body[0].number;
    }
  }
  if (!number) return; // Check Run only (p. ej. push o deployment sin PR asociado).

  const marker = '<!-- audithon-quality-gate -->';
  const body = `${marker}\n${buildSummary(record, gate, auditId)}`;

  const list = await github(`/repos/${repository}/issues/${number}/comments?per_page=100`);
  const existing = Array.isArray(list.body)
    ? list.body.find((comment) => String(comment.body ?? '').includes(marker))
    : null;
  if (existing?.id) {
    await github(`/repos/${repository}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    });
  } else {
    await github(`/repos/${repository}/issues/${number}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  }
}

async function main() {
  if (!apiKey) {
    console.log('::error::api-key is required.');
    process.exit(2);
  }

  console.log(`Auditing preview deploy with Audithon (${baseUrl})…`);
  const record = await runAudit();
  const auditId = record.auditId;
  setOutput('audit-id', auditId);
  setOutput('score', record.scoreBreakdown?.global ?? '');
  setOutput('console-url', `${consoleBase}?audit=${encodeURIComponent(auditId)}`);
  setOutput('report-url', `${apiBase}/audits/${encodeURIComponent(auditId)}/report.md`);
  setOutput('preview-url', env.INPUT_TARGET_URL || record.url);

  const gate = await evaluateGate(auditId);
  setOutput('passed', gate.passed);
  setOutput('findings', (record.findings ?? []).length);
  const counts = { critical: 0, high: 0 };
  for (const finding of record.findings ?? []) {
    if (finding.severity === 'critical') counts.critical += 1;
    if (finding.severity === 'high') counts.high += 1;
  }
  setOutput('critical', counts.critical);
  setOutput('high', counts.high);

  console.log(
    `Audit ${auditId} · score ${record.scoreBreakdown?.global ?? 'n/a'}/100 · gate ${gate.passed ? 'passed' : 'failed'}`
  );
  for (const reason of gate.blockingReasons ?? []) console.log(`::error::${reason}`);

  await publishCheckRun(record, gate, auditId);
  await publishPrComment(record, gate, auditId);

  process.exit(gate.passed ? 0 : 1);
}

main().catch((error) => {
  console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
});
