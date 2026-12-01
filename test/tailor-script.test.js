'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { writeCsv } = require('../src/csv');
const tailorScript = require('../scripts/tailor-resume');
const initScript = require('../scripts/init-master-resume');

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'job-searcher-script-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('tailor-resume: parseArgs lê todas as opções', () => {
  const options = tailorScript.parseArgs([
    '--job=https://www.linkedin.com/jobs/view/1234567',
    '--csv=vagas.csv',
    '--limit=2',
    '--force',
    '--dry-run',
    '--delay=100',
    '--master=/tmp/master.json',
    '--out=/tmp/out',
    '--max-tokens=2000',
  ]);

  assert.equal(options.job, 'https://www.linkedin.com/jobs/view/1234567');
  assert.equal(options.csv, 'vagas.csv');
  assert.equal(options.limit, 2);
  assert.equal(options.force, true);
  assert.equal(options.dryRun, true);
  assert.equal(options.delay, 100);
  assert.equal(options.master, '/tmp/master.json');
  assert.equal(options.out, '/tmp/out');
  assert.equal(options.maxTokens, 2000);
  assert.equal(options.all, false);
});

test('tailor-resume: parseArgs aceita --all e rejeita valores inválidos', () => {
  assert.equal(tailorScript.parseArgs(['--all']).all, true);
  assert.throws(() => tailorScript.parseArgs(['--limit=0']), /maior que zero/);
  assert.throws(() => tailorScript.parseArgs(['--delay=-1']), /maior ou igual a zero/);
  assert.throws(() => tailorScript.parseArgs(['--max-tokens=x']), /maior que zero/);
  assert.throws(() => tailorScript.parseArgs(['--foo']), /Argumento desconhecido/);
});

test('tailor-resume: rowToJob lê o formato atual e o legado', () => {
  const current = tailorScript.rowToJob([
    'Acme',
    'Dev',
    'R$ 1',
    'Node.js',
    'https://www.linkedin.com/jobs/view/slug-4410262237?x=1',
  ]);
  assert.deepEqual(current, {
    id: '4410262237',
    company: 'Acme',
    title: 'Dev',
    salary: 'R$ 1',
    link: 'https://www.linkedin.com/jobs/view/4410262237',
  });

  const legacy = tailorScript.rowToJob(
    ['Acme', 'Dev', 'R$ 1', 'https://www.linkedin.com/jobs/view/4410262237'],
    true
  );
  assert.equal(legacy.id, '4410262237');
  assert.equal(legacy.title, 'Dev');

  assert.equal(tailorScript.rowToJob(['X', 'Y', '', '', 'sem-link']), null);
});

test('tailor-resume: loadJobsFromCsv separa linhas válidas', async (t) => {
  const dir = await tempDir(t);
  const current = path.join(dir, 'vagas.csv');
  await writeCsv(current, [
    ['Acme', 'Dev', 'R$ 1', 'Node.js', 'https://www.linkedin.com/jobs/view/1111111'],
    ['Beta', 'Dev', 'R$ 1', 'Java', 'https://www.linkedin.com/jobs/view/2222222'],
    ['Sem link', 'Dev', 'R$ 1', 'x', ''],
  ]);

  const loaded = await tailorScript.loadJobsFromCsv(current);
  assert.equal(loaded.count, 3);
  assert.equal(loaded.jobs.length, 2);
  assert.equal(loaded.skipped, 1);
  assert.equal(loaded.legacy, false);

  const legacyFile = path.join(dir, 'legado.csv');
  await fs.writeFile(
    legacyFile,
    'Empresa,Título_Vaga,Salário,Link_da_vaga\nAcme,Dev,R$ 1,https://www.linkedin.com/jobs/view/3333333\n'
  );
  const legacy = await tailorScript.loadJobsFromCsv(legacyFile);
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.jobs.length, 1);
  assert.equal(legacy.jobs[0].id, '3333333');
});

test('init-master-resume: parseArgs lê as opções e valida números', () => {
  const options = initScript.parseArgs([
    '--resume=/tmp/curriculo.pdf',
    '--out=/tmp/master.json',
    '--max-chars=30000',
    '--max-tokens=2000',
    '--force',
  ]);
  assert.equal(options.resume, '/tmp/curriculo.pdf');
  assert.equal(options.out, '/tmp/master.json');
  assert.equal(options.maxChars, 30000);
  assert.equal(options.maxTokens, 2000);
  assert.equal(options.force, true);

  assert.throws(() => initScript.parseArgs(['--max-chars=0']), /maior que zero/);
  assert.throws(() => initScript.parseArgs(['--resume=']), /precisa de um caminho/);
  assert.throws(() => initScript.parseArgs(['--foo']), /Argumento desconhecido/);
});
