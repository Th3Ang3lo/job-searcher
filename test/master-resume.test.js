'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  MASTER_BOOTSTRAP_SYSTEM_PROMPT,
  MasterResumeError,
  bootstrapMasterResume,
  buildBootstrapMessages,
  loadMasterResume,
  masterResumeToText,
  normalizeDateValue,
  normalizeLanguage,
  normalizeMasterResume,
  resumeKeywordCorpus,
  saveMasterResume,
  validateMasterResume,
} = require('../src/master-resume');

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'job-searcher-master-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function sampleMaster(overrides = {}) {
  return {
    meta: { language: 'pt-BR' },
    basics: {
      name: 'João da Silva',
      label: 'Desenvolvedor Backend',
      email: 'joao@example.com',
      phone: '+55 11 99999-9999',
      summary: 'Backend com Node.js.',
      location: { city: 'São Paulo', region: 'SP', countryCode: 'BR' },
      profiles: [{ network: 'LinkedIn', url: 'https://linkedin.com/in/joao' }],
    },
    work: [
      {
        name: 'Acme',
        position: 'Desenvolvedor Backend',
        startDate: '2022-01',
        endDate: '',
        location: 'São Paulo, SP',
        highlights: ['Node.js', 'PostgreSQL'],
      },
    ],
    education: [
      {
        institution: 'USP',
        area: 'Computação',
        studyType: 'Bacharelado',
        startDate: '2015',
        endDate: '2019-12',
      },
    ],
    skills: [{ name: 'Backend', keywords: ['Node.js', 'Java'] }],
    certificates: [{ name: 'AWS Certified Developer', issuer: 'AWS', date: '2024-05' }],
    languages: [{ language: 'Português', fluency: 'Nativo' }],
    ...overrides,
  };
}

test('normaliza idiomas suportados', () => {
  assert.equal(normalizeLanguage('pt'), 'pt-BR');
  assert.equal(normalizeLanguage('pt_BR'), 'pt-BR');
  assert.equal(normalizeLanguage('Português'), 'pt-BR');
  assert.equal(normalizeLanguage('en-US'), 'en');
  assert.equal(normalizeLanguage('English'), 'en');
  assert.equal(normalizeLanguage('es'), null);
});

test('normaliza datas em vários formatos', () => {
  assert.equal(normalizeDateValue('2022-01'), '2022-01');
  assert.equal(normalizeDateValue('2022-01-15'), '2022-01');
  assert.equal(normalizeDateValue('01/2022'), '2022-01');
  assert.equal(normalizeDateValue('jan 2022'), '2022-01');
  assert.equal(normalizeDateValue('janeiro de 2022'), '2022-01');
  assert.equal(normalizeDateValue('2022'), '2022');
  assert.equal(normalizeDateValue('Atual', { end: true }), '');
  assert.equal(normalizeDateValue('Present', { end: true }), '');
});

test('normaliza aliases, skills soltas e remove duplicatas', () => {
  const { resume, warnings } = normalizeMasterResume({
    meta: { language: 'pt_BR' },
    basics: { name: '  João   da Silva ', email: 'joao@example.com' },
    work: [
      {
        company: 'Acme',
        title: 'Dev',
        startDate: '01/2022',
        endDate: 'atual',
        highlights: ['Node.js', 'node.js', 'Spring Boot'],
      },
    ],
    education: [{ school: 'USP', degree: 'Bacharelado', field: 'Computação', startDate: '2015' }],
    skills: ['Node.js', { name: 'Backend', keywords: ['Java', 'node.js'] }, { name: 'Docker' }],
    certificates: [{ name: 'Cert', issuer: 'X', date: 'mai 2024' }],
  });

  assert.deepEqual(warnings, []);
  assert.equal(resume.meta.language, 'pt-BR');
  assert.equal(resume.basics.name, 'João da Silva');
  assert.equal(resume.work[0].name, 'Acme');
  assert.equal(resume.work[0].position, 'Dev');
  assert.equal(resume.work[0].startDate, '2022-01');
  assert.equal(resume.work[0].endDate, '');
  assert.deepEqual(resume.work[0].highlights, ['Node.js', 'Spring Boot']);
  assert.equal(resume.education[0].institution, 'USP');
  assert.equal(resume.skills.length, 2);
  assert.deepEqual(resume.skills[0].keywords, ['Node.js', 'Docker']);
  assert.deepEqual(resume.skills[1].keywords, ['Java']);
  assert.equal(resume.certificates[0].date, '2024-05');
});

test('rejeita versão de schema desconhecida', () => {
  assert.throws(
    () => normalizeMasterResume({ schemaVersion: 2, basics: { name: 'X' } }),
    /Versão de schema não suportada/
  );
});

test('valida nome, contato, experiências e datas', () => {
  const { resume } = normalizeMasterResume(sampleMaster({ basics: { name: '' } }));
  const invalid = validateMasterResume(resume);
  assert.ok(invalid.errors.some((error) => /nome/.test(error)));
  assert.ok(invalid.errors.some((error) => /contato/.test(error)));

  const badDate = normalizeMasterResume(
    sampleMaster({
      work: [
        {
          name: 'Acme',
          position: 'Dev',
          startDate: '2022-13',
          highlights: ['x'],
        },
      ],
    })
  ).resume;
  assert.ok(
    validateMasterResume(badDate).errors.some((error) => /data de início inválida/.test(error))
  );

  const noSections = normalizeMasterResume({
    basics: { name: 'X', email: 'x@example.com' },
  }).resume;
  assert.ok(
    validateMasterResume(noSections).errors.some((error) => /ao menos uma experiência/.test(error))
  );
});

test('gera texto e corpus sem empresas para checagem de lastro', () => {
  const { resume } = normalizeMasterResume(sampleMaster());
  const text = masterResumeToText(resume);
  assert.match(text, /João da Silva/);
  assert.match(text, /Experiência Profissional/);
  assert.match(text, /Node\.js/);

  const corpus = resumeKeywordCorpus(resume);
  assert.match(corpus, /Node\.js/);
  assert.match(corpus, /PostgreSQL/);
  assert.doesNotMatch(corpus, /Acme/);
  assert.doesNotMatch(corpus, /USP/);
});

test('loadMasterResume lê o exemplo versionado', async () => {
  const resume = await loadMasterResume(path.join(__dirname, '..', 'curriculo.example.json'));
  assert.equal(resume.basics.name, 'Pessoa Exemplo');
  assert.ok(resume.work.length >= 1);
});

test('loadMasterResume explica JSON e currículo inválidos', async (t) => {
  const dir = await tempDir(t);
  const invalidJson = path.join(dir, 'invalido.json');
  await fs.writeFile(invalidJson, '{ nope');
  await assert.rejects(() => loadMasterResume(invalidJson), /não é JSON válido/);

  const invalidResume = path.join(dir, 'incompleto.json');
  await fs.writeFile(invalidResume, JSON.stringify({ basics: { name: '' } }));
  await assert.rejects(() => loadMasterResume(invalidResume), /Currículo mestre inválido/);
});

test('saveMasterResume grava de forma atômica e recarrega', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'sub', 'master.json');
  const { resume } = normalizeMasterResume(sampleMaster());

  await saveMasterResume(file, resume);
  const loaded = await loadMasterResume(file);
  assert.equal(loaded.basics.name, 'João da Silva');
  assert.equal(loaded.work[0].startDate, '2022-01');
});

test('o prompt de bootstrap contém o texto e as regras', () => {
  const messages = buildBootstrapMessages('Meu currículo em PDF');
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /Não invente/);
  assert.match(messages[0].content, /meta\.language/);
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /Meu currículo em PDF/);
  assert.match(MASTER_BOOTSTRAP_SYSTEM_PROMPT, /Responda somente com o JSON/);
});

test('bootstrapMasterResume aceita JSON válido e cercado por markdown', async () => {
  const content = JSON.stringify(sampleMaster());
  const result = await bootstrapMasterResume({
    text: 'texto do pdf',
    llm: { model: 'fake' },
    completion: async () => ({
      content: '```json\n' + content + '\n```',
      finishReason: 'stop',
      usage: { total_tokens: 10 },
    }),
  });

  assert.equal(result.resume.basics.name, 'João da Silva');
  assert.equal(result.attempts, 1);
  assert.equal(result.finishReason, 'stop');
});

test('bootstrapMasterResume tenta reparar um JSON incompleto', async () => {
  const calls = [];
  const result = await bootstrapMasterResume({
    text: 'texto do pdf',
    llm: { model: 'fake' },
    completion: async ({ messages, maxTokens }) => {
      calls.push({ messages, maxTokens });
      if (calls.length === 1) {
        return { content: JSON.stringify({ basics: {} }), finishReason: 'stop' };
      }
      return { content: JSON.stringify(sampleMaster()), finishReason: 'stop' };
    },
  });

  assert.equal(result.attempts, 2);
  assert.equal(calls.length, 2);
  assert.match(
    calls[1].messages[calls[1].messages.length - 1].content,
    /Corrija apenas estes problemas/
  );
});

test('bootstrapMasterResume dobra os tokens após truncamento', async () => {
  const calls = [];
  const result = await bootstrapMasterResume({
    text: 'texto do pdf',
    llm: { model: 'fake' },
    maxTokens: 1000,
    completion: async ({ maxTokens }) => {
      calls.push(maxTokens);
      if (calls.length === 1) return { content: '', finishReason: 'length' };
      return { content: JSON.stringify(sampleMaster()), finishReason: 'stop' };
    },
  });

  assert.deepEqual(calls, [1000, 2000]);
  assert.equal(result.attempts, 2);
});

test('bootstrapMasterResume desiste após dois JSONs inválidos', async () => {
  await assert.rejects(
    () =>
      bootstrapMasterResume({
        text: 'texto do pdf',
        llm: { model: 'fake' },
        completion: async () => ({ content: '{"basics":{}}', finishReason: 'stop' }),
      }),
    (error) => {
      assert.ok(error instanceof MasterResumeError);
      assert.ok(error.errors.length > 0);
      return true;
    }
  );
});

test('bootstrapMasterResume não embrulha erros HTTP (429)', async () => {
  const rateLimit = new Error('rate limit');
  rateLimit.status = 429;
  rateLimit.rateLimited = true;

  await assert.rejects(
    () =>
      bootstrapMasterResume({
        text: 'texto do pdf',
        llm: { model: 'fake' },
        completion: async () => {
          throw rateLimit;
        },
      }),
    (error) => {
      assert.equal(error, rateLimit);
      assert.equal(error.status, 429);
      return true;
    }
  );
});
