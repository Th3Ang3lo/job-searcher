#!/usr/bin/env node
'use strict';

const { loadConfig } = require('../src/config');
const { readExistingJobs } = require('../src/csv');
const { isLlmConfigured } = require('../src/llm');
const { fetchJobDetailFor, jobFromArgument } = require('../src/job-source');
const { loadMasterResume } = require('../src/master-resume');
const { loadSystemPrompt } = require('../src/prompt');
const {
  artifactPaths,
  findExistingArtifact,
  generateTailoredResume,
} = require('../src/tailor');
const { runTailorBatch } = require('../src/tailor-batch');
const { canonicalJobUrl, extractJobId, isRateLimitError } = require('../src/util');

const HELP = `Uso: node scripts/tailor-resume.js (--job=LINK|ID | --all) [opções]

Gera um currículo em PDF adaptado para cada vaga, a partir do currículo mestre
(MASTER_RESUME_FILE) e da descrição da vaga. O PDF usa um template ATS de coluna
única e texto real. Para cada vaga também é gravado um JSON lateral com a
cobertura das palavras-chave e os avisos de validação.

Opções:
  --job=LINK|ID     Gera apenas para esta vaga: link do LinkedIn, link de outro
                    site (ex.: inhire, Gupy, Greenhouse) ou id numérico do LinkedIn
  --all             Gera para todas as vagas do CSV (vagas.csv por padrão)
  --csv=PATH        CSV usado com --all
  --limit=N         Processa no máximo N vagas novas nesta execução
  --force           Regenera mesmo quando o PDF já existe
  --dry-run         Consulta as vagas e mostra os destinos, sem chamar o LLM nem gravar
  --delay=MS        Intervalo entre vagas (padrão: REQUEST_DELAY_MS do .env)
  --master=PATH     Currículo mestre JSON (padrão: curriculo/master.json)
  --out=DIR         Diretório de saída (padrão: curriculo/gerados)
  --max-tokens=N    Limite de tokens da resposta do LLM (padrão: TAILOR_MAX_TOKENS)
  -h, --help        Mostra esta ajuda`;

function parsePositiveInt(value, flag) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${flag} precisa ser um número inteiro maior que zero.`);
  }
  return number;
}

function parseArgs(argv) {
  const options = {
    job: null,
    all: false,
    csv: null,
    limit: null,
    force: false,
    dryRun: false,
    delay: null,
    master: null,
    out: null,
    maxTokens: null,
    help: false,
  };

  for (const argument of argv) {
    if (argument === '--all') options.all = true;
    else if (argument === '--force') options.force = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument.startsWith('--job=')) {
      options.job = argument.slice('--job='.length).trim();
      if (!options.job) throw new Error('--job precisa de um link ou id.');
    } else if (argument.startsWith('--csv=')) {
      options.csv = argument.slice('--csv='.length);
    } else if (argument.startsWith('--limit=')) {
      options.limit = parsePositiveInt(argument.slice('--limit='.length), '--limit');
    } else if (argument.startsWith('--delay=')) {
      const delay = Number.parseInt(argument.slice('--delay='.length), 10);
      if (!Number.isFinite(delay) || delay < 0) {
        throw new Error('--delay precisa ser um número inteiro maior ou igual a zero.');
      }
      options.delay = delay;
    } else if (argument.startsWith('--master=')) {
      options.master = argument.slice('--master='.length);
    } else if (argument.startsWith('--out=')) {
      options.out = argument.slice('--out='.length);
    } else if (argument.startsWith('--max-tokens=')) {
      options.maxTokens = parsePositiveInt(argument.slice('--max-tokens='.length), '--max-tokens');
    } else {
      throw new Error(`Argumento desconhecido: ${argument}. Use --help.`);
    }
  }

  return options;
}

function rowToJob(row, legacy = false) {
  const link = legacy ? row[3] : row[4];
  const id = extractJobId(link || '');
  if (!id) return null;
  return {
    id,
    company: row[0] || '',
    title: row[1] || '',
    salary: row[2] || '',
    link: canonicalJobUrl(link),
  };
}

async function loadJobsFromCsv(csvFile) {
  const existing = await readExistingJobs(csvFile);
  const jobs = [];
  let skipped = 0;

  for (const row of existing.rows) {
    const job = rowToJob(row, existing.legacy);
    if (job) jobs.push(job);
    else skipped++;
  }

  return { jobs, skipped, count: existing.count, legacy: existing.legacy };
}

function describe(job) {
  const title = job.title || '(sem título)';
  const company = job.company ? ` — ${job.company}` : '';
  return `${title}${company}`;
}

function printCoverage(coverage) {
  if (!coverage || !coverage.total) {
    console.log('  Cobertura: a vaga não pediu tecnologias explícitas.');
    return;
  }
  const missing = coverage.missing.length ? `; faltando: ${coverage.missing.join(', ')}` : '';
  console.log(
    `  Cobertura: ${coverage.covered.length}/${coverage.total} (${coverage.rate}%)${missing}`
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  if (Boolean(options.job) === Boolean(options.all)) {
    throw new Error('Use --job=LINK|ID ou --all (exatamente um dos dois).');
  }

  const config = loadConfig({
    csv: options.csv,
    master: options.master,
    out: options.out,
    maxTokens: options.maxTokens,
  });

  if (!isLlmConfigured(config.llm)) {
    throw new Error(
      'A geração de currículos requer LLM_API_KEY, LLM_BASE_URL e LLM_MODEL no .env.'
    );
  }

  console.log(`Currículo mestre: ${config.masterResumeFile}`);
  if (config.proxy) {
    console.log(`Proxy: ${config.proxy.description}`);
  }
  const master = await loadMasterResume(config.masterResumeFile, {
    onWarning: (message) => console.warn(`AVISO: ${message}`),
  });
  const systemPrompt = await loadSystemPrompt(config.tailorPromptFile);
  console.log(`Saída: ${config.resumeOutputDir}`);
  console.log('');

  let jobs;
  let skippedRows = 0;

  if (options.job) {
    const job = jobFromArgument(options.job);
    if (!job) {
      throw new Error('--job precisa ser um link de vaga ou um id numérico do LinkedIn.');
    }
    jobs = [job];
    console.log(`Vaga: ${job.link}`);
  } else {
    const csv = await loadJobsFromCsv(config.csvFile);
    if (!csv.jobs.length) {
      console.log(`Nenhuma vaga com link válido em ${config.csvFile}; nada a fazer.`);
      return;
    }
    jobs = csv.jobs;
    skippedRows = csv.skipped;
    console.log(
      `${csv.count} linha(s) em ${config.csvFile}; ${csv.jobs.length} com link válido.`
    );
  }

  if (options.dryRun) {
    console.log('Modo simulação: as descrições serão consultadas, mas o LLM não será chamado.');
  }
  console.log('');

  const result = await runTailorBatch({
    jobs,
    master,
    systemPrompt,
    llm: config.llm,
    outputDir: config.resumeOutputDir,
    maxTokens: config.tailorMaxTokens,
    delayMs: options.delay != null ? options.delay : config.delayMs,
    limit: options.limit || Number.POSITIVE_INFINITY,
    force: options.force,
    dryRun: options.dryRun,
    fetchDetail: fetchJobDetailFor,
    tailorJob: generateTailoredResume,
    findExisting: findExistingArtifact,
    onProgress: ({ status, job, error, existingPath, result: generated, index, total }) => {
      const prefix = status === 'skipped' ? '' : `[${index}/${total}] `;

      if (status === 'skipped') {
        console.log(
          `${prefix}${describe(job)}: já existe (${existingPath || 'artefato anterior'}); ` +
            'use --force para regenerar.'
        );
        return;
      }

      if (status === 'failed') {
        console.warn(`${prefix}${describe(job)}: falha — ${error.message}`);
        return;
      }

      if (status === 'dry-run') {
        const paths = artifactPaths(config.resumeOutputDir, {
          company: job.company,
          title: job.title,
          id: job.id,
        });
        console.log(`${prefix}${describe(job)}: seria gerado em ${paths.pdfPath}`);
        return;
      }

      if (status === 'generated') {
        console.log(`${prefix}${describe(job)}: ${generated.pdfPath}`);
        printCoverage(generated.coverage);
        for (const warning of generated.warnings || []) {
          console.warn(`  AVISO: ${warning}`);
        }
        if (generated.droppedSkills && generated.droppedSkills.length) {
          console.warn(
            `  Habilidades removidas por falta de lastro: ${generated.droppedSkills.join(', ')}`
          );
        }
      }
    },
  });

  console.log('');
  console.log(
    `Resumo: ${result.generated} currículo(s) gerado(s), ${result.skipped} pulada(s), ` +
      `${result.failed} falha(s), ${result.fetched} vaga(s) aberta(s)` +
      `${result.stopped && !result.rateLimited ? ', interrompido após falhas seguidas' : ''}` +
      `${skippedRows ? `, ${skippedRows} linha(s) do CSV sem link` : ''}.`
  );

  if (result.rateLimited) {
    console.warn(
      'Interrompido: o LinkedIn ou o LLM limitou as requisições (HTTP 429/999). ' +
        'Aguarde alguns minutos e rode de novo; os currículos já gerados estão salvos.'
    );
    process.exitCode = 1;
  } else if (result.stopped) {
    console.warn(
      'Parado após várias falhas seguidas. Verifique as mensagens acima; ' +
        'os currículos já gerados estão salvos.'
    );
  }

  if (options.job && result.failed && !result.generated) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Erro: ${error.message}`);
    if (isRateLimitError(error)) {
      console.error(
        'Dica: o LinkedIn ou o LLM está limitando as requisições. Aguarde alguns minutos ' +
          'e rode de novo com --limit menor.'
      );
    }
    if (process.env.DEBUG) console.error(error.stack);
    process.exitCode = 1;
  });
}

module.exports = {
  HELP,
  parseArgs,
  rowToJob,
  loadJobsFromCsv,
  main,
};
