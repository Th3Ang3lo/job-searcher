'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mergeJobDetail, runTailorBatch } = require('../src/tailor-batch');

const MASTER = { meta: { language: 'pt-BR' }, basics: { name: 'X' }, work: [] };
const PROMPT = 'prompt';
const LLM = { model: 'fake' };

function makeJobs() {
  return [
    { id: '1111111', link: 'https://www.linkedin.com/jobs/view/1111111', company: 'A', title: 'Dev A' },
    { id: '2222222', link: 'https://www.linkedin.com/jobs/view/2222222', company: 'B', title: 'Dev B' },
    { id: '3333333', link: 'https://www.linkedin.com/jobs/view/3333333', company: 'C', title: 'Dev C' },
  ];
}

function baseOptions(overrides = {}) {
  return {
    jobs: makeJobs(),
    master: MASTER,
    systemPrompt: PROMPT,
    llm: LLM,
    outputDir: '/tmp/saida',
    delayMs: 0,
    fetchDetail: async (job) => ({
      id: job.id,
      title: `Título ${job.id}`,
      description: `Descrição ${job.id}`,
    }),
    tailorJob: async () => ({ status: 'generated', pdfPath: '/tmp/saida/currículo.pdf' }),
    findExisting: async () => null,
    sleepFn: async () => {},
    ...overrides,
  };
}

test('mergeJobDetail prefere os dados da página e mantém os do CSV', () => {
  const merged = mergeJobDetail(
    { id: '1', company: 'CSV', title: 'CSV', salary: 'R$ 1', link: 'x' },
    { title: 'Da página', location: 'Remoto', description: 'Descrição' }
  );
  assert.equal(merged.title, 'Da página');
  assert.equal(merged.company, 'CSV');
  assert.equal(merged.salary, 'R$ 1');
  assert.equal(merged.location, 'Remoto');
  assert.equal(merged.description, 'Descrição');
});

test('gera um currículo por vaga e passa os parâmetros corretos', async () => {
  const calls = [];
  const events = [];
  const result = await runTailorBatch(
    baseOptions({
      tailorJob: async (options) => {
        calls.push(options);
        return { status: 'generated', pdfPath: `/tmp/saida/${options.job.id}.pdf` };
      },
      onProgress: (event) => events.push(event),
    })
  );

  assert.equal(result.total, 3);
  assert.equal(result.processed, 3);
  assert.equal(result.generated, 3);
  assert.equal(result.failed, 0);
  assert.equal(result.fetched, 3);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].master, MASTER);
  assert.equal(calls[0].systemPrompt, PROMPT);
  assert.equal(calls[0].llm, LLM);
  assert.equal(calls[0].outputDir, '/tmp/saida');
  assert.equal(calls[0].job.company, 'A');
  assert.equal(calls[0].job.description, 'Descrição 1111111');
  assert.deepEqual(
    events.map((event) => event.status),
    ['generated', 'generated', 'generated']
  );
});

test('pula artefatos existentes antes de buscar a vaga', async () => {
  const fetched = [];
  const result = await runTailorBatch(
    baseOptions({
      findExisting: async (dir, id) =>
        id === '2222222' ? '/tmp/saida/B - Dev B (2222222).pdf' : null,
      fetchDetail: async (job) => {
        fetched.push(job.id);
        return { description: 'x' };
      },
      tailorJob: async () => ({ status: 'generated', pdfPath: '/tmp/saida/x.pdf' }),
    })
  );

  assert.deepEqual(fetched, ['1111111', '3333333']);
  assert.equal(result.generated, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.processed, 2);
});

test('respeita o limite de vagas processadas', async () => {
  let calls = 0;
  const result = await runTailorBatch(
    baseOptions({
      limit: 1,
      tailorJob: async () => {
        calls++;
        return { status: 'generated', pdfPath: '/tmp/x.pdf' };
      },
    })
  );

  assert.equal(result.processed, 1);
  assert.equal(result.generated, 1);
  assert.equal(calls, 1);
});

test('dryRun consulta as vagas mas não chama o LLM nem grava', async () => {
  let tailored = 0;
  const events = [];
  const result = await runTailorBatch(
    baseOptions({
      dryRun: true,
      tailorJob: async () => {
        tailored++;
        return { status: 'generated' };
      },
      onProgress: (event) => events.push(event),
    })
  );

  assert.equal(tailored, 0);
  assert.equal(result.generated, 0);
  assert.equal(result.processed, 3);
  assert.equal(events.length, 3);
  assert.ok(events.every((event) => event.status === 'dry-run'));
});

test('para imediatamente em rate limit do LinkedIn', async () => {
  const rateLimit = new Error('429');
  rateLimit.status = 429;
  let calls = 0;

  const result = await runTailorBatch(
    baseOptions({
      fetchDetail: async (job) => {
        calls++;
        if (job.id === '2222222') throw rateLimit;
        return { title: 'Dev', description: 'x' };
      },
    })
  );

  assert.equal(calls, 2);
  assert.equal(result.rateLimited, true);
  assert.equal(result.stopped, true);
  assert.equal(result.generated, 1);
  assert.equal(result.failed, 1);
});

test('para imediatamente em rate limit do LLM', async () => {
  const rateLimit = new Error('429');
  rateLimit.status = 429;

  const result = await runTailorBatch(
    baseOptions({
      tailorJob: async () => {
        throw rateLimit;
      },
    })
  );

  assert.equal(result.rateLimited, true);
  assert.equal(result.stopped, true);
  assert.equal(result.processed, 1);
  assert.equal(result.failed, 1);
});

test('para após várias falhas seguidas', async () => {
  const jobs = Array.from({ length: 8 }, (_, index) => ({
    id: `12345${index}`,
    link: `https://www.linkedin.com/jobs/view/12345${index}`,
    company: 'X',
    title: 'Dev',
  }));

  const result = await runTailorBatch(
    baseOptions({
      jobs,
      fetchDetail: async () => {
        throw new Error('falhou');
      },
    })
  );

  assert.equal(result.stopped, true);
  assert.equal(result.rateLimited, false);
  assert.equal(result.processed, 5);
  assert.equal(result.failed, 5);
});

test('vaga sem descrição falha sem chamar o LLM', async () => {
  let tailored = 0;
  const result = await runTailorBatch(
    baseOptions({
      jobs: [makeJobs()[0]],
      fetchDetail: async () => ({ title: 'Dev', description: '' }),
      tailorJob: async () => {
        tailored++;
        return { status: 'generated' };
      },
    })
  );

  assert.equal(tailored, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.processed, 1);
});

test('descarta linhas sem id ou link válidos', async () => {
  const result = await runTailorBatch(
    baseOptions({
      jobs: [
        { company: 'Sem link', title: 'Dev' },
        { id: '1234567', link: 'https://www.linkedin.com/jobs/view/1234567', title: 'Dev' },
      ],
    })
  );

  assert.equal(result.total, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.processed, 1);
});

test('espera entre vagas e não depois da última', async () => {
  const delays = [];
  await runTailorBatch(
    baseOptions({
      delayMs: 25,
      sleepFn: async (ms) => delays.push(ms),
    })
  );

  assert.deepEqual(delays, [25, 25]);
});
