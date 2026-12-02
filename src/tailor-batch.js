'use strict';

const { findExistingArtifact } = require('./tailor');
const { extractJobId, isRateLimitError, sleep } = require('./util');

const JOB_FIELDS = ['title', 'company', 'location', 'salary', 'description'];

function mergeJobDetail(job, detail) {
  const merged = { ...job };
  for (const field of JOB_FIELDS) {
    if (detail && detail[field]) merged[field] = detail[field];
  }
  return merged;
}

/**
 * Percorre vagas em lote e gera um currículo por vaga, com as mesmas
 * convenções do backfill: espera entre tentativas, para no primeiro 429 e
 * interrompe após várias falhas seguidas. `tailorJob` e `fetchDetail` são
 * injetáveis para teste; `fetchDetail` recebe a vaga (id e link) para que o
 * chamador decida entre LinkedIn e outros sites. Em dryRun a descrição é
 * consultada, mas o LLM não é chamado e nada é gravado.
 */
async function runTailorBatch({
  jobs,
  master,
  systemPrompt,
  llm,
  outputDir,
  maxTokens = 4000,
  delayMs = 1500,
  limit = Number.POSITIVE_INFINITY,
  force = false,
  dryRun = false,
  fetchDetail,
  tailorJob,
  findExisting = findExistingArtifact,
  sleepFn = sleep,
  onProgress = () => {},
  maxConsecutiveFailures = 5,
}) {
  if (!Array.isArray(jobs)) {
    throw new Error('As vagas precisam ser um array.');
  }
  if (typeof fetchDetail !== 'function') {
    throw new Error('fetchDetail não informado.');
  }
  if (typeof tailorJob !== 'function') {
    throw new Error('tailorJob não informado.');
  }

  const targets = [];
  let skipped = 0;

  for (const job of jobs) {
    const id = (job && (job.id || extractJobId(job.link))) || null;
    if (!id) {
      skipped++;
      continue;
    }
    targets.push({ ...job, id });
  }

  let processed = 0;
  let generated = 0;
  let failed = 0;
  let fetched = 0;
  let consecutiveFailures = 0;
  let stopped = false;
  let rateLimited = false;

  for (const job of targets) {
    if (processed >= limit) break;

    if (!force) {
      const existing = await findExisting(outputDir, job.id);
      if (existing) {
        skipped++;
        onProgress({
          status: 'skipped',
          job,
          existingPath: existing,
          index: processed,
          total: targets.length,
        });
        continue;
      }
    }

    processed++;

    let detail = null;
    let error = null;
    try {
      detail = await fetchDetail(job);
      fetched++;
      consecutiveFailures = 0;
    } catch (caught) {
      error = caught;
      failed++;
      consecutiveFailures++;
      if (isRateLimitError(caught)) {
        rateLimited = true;
        stopped = true;
      }
      onProgress({
        status: 'failed',
        job,
        error,
        index: processed,
        total: targets.length,
      });
      if (rateLimited) break;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        stopped = true;
        break;
      }
      if (processed < limit && processed < targets.length) await sleepFn(delayMs);
      continue;
    }

    const merged = mergeJobDetail(job, detail);

    if (!merged.title) {
      failed++;
      consecutiveFailures++;
      onProgress({
        status: 'failed',
        job: merged,
        error: new Error('vaga sem título'),
        index: processed,
        total: targets.length,
      });
      if (consecutiveFailures >= maxConsecutiveFailures) {
        stopped = true;
        break;
      }
      if (processed < limit && processed < targets.length) await sleepFn(delayMs);
      continue;
    }

    if (!merged.description) {
      failed++;
      consecutiveFailures++;
      onProgress({
        status: 'failed',
        job: merged,
        error: new Error('descrição da vaga não disponível'),
        index: processed,
        total: targets.length,
      });
      if (consecutiveFailures >= maxConsecutiveFailures) {
        stopped = true;
        break;
      }
      if (processed < limit && processed < targets.length) await sleepFn(delayMs);
      continue;
    }

    if (dryRun) {
      onProgress({
        status: 'dry-run',
        job: merged,
        index: processed,
        total: targets.length,
      });
      if (processed < limit && processed < targets.length) await sleepFn(delayMs);
      continue;
    }

    try {
      const result = await tailorJob({
        job: merged,
        master,
        systemPrompt,
        llm,
        outputDir,
        maxTokens,
        force,
      });
      consecutiveFailures = 0;
      if (result && result.status === 'skipped') {
        skipped++;
        onProgress({
          status: 'skipped',
          job: merged,
          existingPath: result.existingPath,
          index: processed,
          total: targets.length,
        });
      } else {
        generated++;
        onProgress({
          status: 'generated',
          job: merged,
          result,
          index: processed,
          total: targets.length,
        });
      }
    } catch (caught) {
      error = caught;
      failed++;
      consecutiveFailures++;
      if (isRateLimitError(caught)) {
        rateLimited = true;
        stopped = true;
      }
      onProgress({
        status: 'failed',
        job: merged,
        error,
        index: processed,
        total: targets.length,
      });
      if (rateLimited) break;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        stopped = true;
        break;
      }
    }

    if (processed < limit && processed < targets.length) await sleepFn(delayMs);
  }

  return {
    total: targets.length,
    processed,
    generated,
    skipped,
    failed,
    fetched,
    stopped,
    rateLimited,
  };
}

module.exports = {
  mergeJobDetail,
  runTailorBatch,
};
