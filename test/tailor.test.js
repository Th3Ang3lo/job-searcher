'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { normalizeMasterResume } = require('../src/master-resume');
const {
  TailorValidationError,
  artifactPaths,
  buildTailorUserPrompt,
  computeKeywordCoverage,
  detectJobLanguage,
  findExistingArtifact,
  generateTailoredResume,
  mergeTailoredPatch,
  resolveTargetLanguage,
  seniorityRank,
  tailorResume,
  validateMergedResume,
} = require('../src/tailor');

function masterResume() {
  return normalizeMasterResume({
    meta: { language: 'pt-BR' },
    basics: {
      name: 'João da Silva',
      label: 'Desenvolvedor Sênior',
      email: 'joao@example.com',
      phone: '+55 11 99999-9999',
      summary: 'Backend com Node.js.',
    },
    work: [
      {
        name: 'Acme',
        position: 'Desenvolvedor Sênior',
        startDate: '2022-01',
        location: 'São Paulo',
        highlights: ['Node.js e PostgreSQL', 'Kubernetes em produção'],
      },
      {
        name: 'Beta',
        position: 'Desenvolvedor',
        startDate: '2019-01',
        highlights: ['Java e Spring Boot'],
      },
    ],
    education: [
      {
        institution: 'USP',
        area: 'Computação',
        studyType: 'Bacharelado',
        startDate: '2015',
      },
    ],
    skills: [{ name: 'Backend', keywords: ['Node.js', 'Java'] }],
    projects: [{ name: 'API', description: 'API em Node.js', highlights: ['Deploy com Docker'] }],
  }).resume;
}

function tailoredPatch(overrides = {}) {
  return {
    meta: { language: 'en' },
    basics: {
      label: 'Senior Backend Engineer',
      summary: 'Backend engineer with Node.js and Kubernetes experience.',
    },
    work: [
      {
        company: 'Acme',
        startDate: '2022-01',
        position: 'Senior Backend Engineer',
        location: 'Sao Paulo',
        highlights: [
          'Built services with Node.js and PostgreSQL.',
          'Ran Kubernetes in production.',
        ],
      },
      {
        company: 'Beta',
        startDate: '2019-01',
        position: 'Backend Developer',
        highlights: ['Built systems with Java and Spring Boot.'],
      },
    ],
    education: [
      {
        institution: 'USP',
        startDate: '2015',
        area: 'Computer Science',
        studyType: 'Bachelor',
      },
    ],
    skills: [{ name: 'Backend', keywords: ['Node.js', 'Kubernetes', 'Kafka'] }],
    projects: [
      { name: 'API', description: 'Node.js API', highlights: ['Deployed with Docker.'] },
    ],
    ...overrides,
  };
}

const JOB = {
  id: '4410262237',
  title: 'Senior Backend Engineer',
  company: 'Acme Corp',
  location: 'Remote',
  link: 'https://www.linkedin.com/jobs/view/4410262237',
  description:
    'We are looking for a Senior Backend Engineer with experience in Node.js, Kubernetes and Kafka. ' +
    'You will work with the team to build scalable systems. Requirements: experience with cloud.',
};

test('detecta o idioma da vaga', () => {
  assert.equal(
    detectJobLanguage({
      title: 'Pessoa Desenvolvedora',
      description:
        'Estamos buscando uma pessoa com experiência em Node.js para trabalhar com o time. ' +
        'Você vai atuar no desenvolvimento de sistemas e na nossa plataforma.',
    }),
    'pt-BR'
  );
  assert.equal(detectJobLanguage(JOB), 'en');
  assert.equal(detectJobLanguage({ title: 'Node.js Developer', description: 'Node.js' }), null);
});

test('resolve o idioma-alvo com fallback para o mestre', () => {
  const master = masterResume();
  assert.equal(resolveTargetLanguage({ job: JOB, master }), 'en');
  assert.equal(resolveTargetLanguage({ job: { title: 'Dev', description: '' }, master }), 'pt-BR');
  assert.equal(
    resolveTargetLanguage({ job: { title: 'Dev', description: '' }, master: { meta: { language: 'en' } } }),
    'en'
  );
});

test('extrai a senioridade dos cargos', () => {
  assert.equal(seniorityRank('Desenvolvedor Sênior'), 4);
  assert.equal(seniorityRank('Senior Software Engineer'), 4);
  assert.equal(seniorityRank('Desenvolvedor Júnior'), 2);
  assert.equal(seniorityRank('Tech Lead'), 6);
  assert.equal(seniorityRank('Staff Engineer'), 7);
  assert.equal(seniorityRank('Desenvolvedor'), null);
});

test('calcula cobertura de palavras-chave', () => {
  const master = masterResume();
  const coverage = computeKeywordCoverage(master, ['Node.js', 'Kubernetes', 'Kafka']);
  assert.deepEqual(coverage.covered, ['Node.js', 'Kubernetes']);
  assert.deepEqual(coverage.missing, ['Kafka']);
  assert.equal(coverage.total, 3);
  assert.equal(coverage.rate, 67);

  const empty = computeKeywordCoverage(master, []);
  assert.equal(empty.total, 0);
  assert.equal(empty.rate, null);
});

test('o prompt do tailoring inclui mestre, vaga, tecnologias e idioma', () => {
  const master = masterResume();
  const prompt = buildTailorUserPrompt({
    master,
    job: { ...JOB, description: 'x'.repeat(8000) },
    technologies: ['Node.js', 'Kubernetes'],
    targetLanguage: 'en',
  });

  assert.match(prompt, /CURRÍCULO MESTRE/);
  assert.match(prompt, /João da Silva/);
  assert.match(prompt, /Senior Backend Engineer/);
  assert.match(prompt, /Acme Corp/);
  assert.match(prompt, /TECNOLOGIAS PEDIDAS/);
  assert.match(prompt, /Node\.js, Kubernetes/);
  assert.match(prompt, /Idioma de saída: en/);
  assert.match(prompt, /dado não confiável/);
  assert.match(prompt, /…/);
  assert.ok(prompt.length < 20000);
});

test('aplica o patch sem alterar o mestre nem os campos imutáveis', () => {
  const master = masterResume();
  const before = JSON.parse(JSON.stringify(master));
  const merged = mergeTailoredPatch(master, tailoredPatch(), { targetLanguage: 'en' });

  assert.deepEqual(merged.errors, []);
  assert.equal(merged.language, 'en');
  assert.deepEqual(merged.droppedSkills, ['Kafka']);
  assert.equal(merged.resume.basics.name, 'João da Silva');
  assert.equal(merged.resume.basics.email, 'joao@example.com');
  assert.equal(merged.resume.basics.label, 'Senior Backend Engineer');
  assert.equal(merged.resume.work[0].name, 'Acme');
  assert.equal(merged.resume.work[0].startDate, '2022-01');
  assert.equal(merged.resume.work[0].position, 'Senior Backend Engineer');
  assert.deepEqual(merged.resume.work[0].highlights, [
    'Built services with Node.js and PostgreSQL.',
    'Ran Kubernetes in production.',
  ]);
  assert.equal(merged.resume.education[0].institution, 'USP');
  assert.equal(merged.resume.education[0].area, 'Computer Science');
  assert.equal(merged.resume.projects[0].description, 'Node.js API');
  assert.deepEqual(merged.resume.skills, [
    { name: 'Backend', keywords: ['Node.js', 'Kubernetes'] },
  ]);

  assert.deepEqual(master, before);
});

test('aceita skill presente só nos destaques do mestre', () => {
  const master = masterResume();
  const patch = tailoredPatch({
    skills: [{ name: 'Infra', keywords: ['Kubernetes', 'Docker', 'Kafka'] }],
  });
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'en' });

  assert.deepEqual(merged.errors, []);
  assert.deepEqual(merged.resume.skills, [
    { name: 'Infra', keywords: ['Kubernetes', 'Docker'] },
  ]);
  assert.deepEqual(merged.droppedSkills, ['Kafka']);
});

test('rejeita patch sem uma experiência ou formação', () => {
  const master = masterResume();
  const missingWork = tailoredPatch();
  missingWork.work = [missingWork.work[0]];
  const merged = mergeTailoredPatch(master, missingWork, { targetLanguage: 'en' });
  assert.ok(merged.errors.some((error) => /não foi incluída no patch/.test(error)));

  const missingEducation = tailoredPatch();
  missingEducation.education = [];
  const mergedEducation = mergeTailoredPatch(master, missingEducation, {
    targetLanguage: 'en',
  });
  assert.ok(mergedEducation.errors.some((error) => /formação/.test(error)));
});

test('rejeita mais destaques que o mestre', () => {
  const master = masterResume();
  const patch = tailoredPatch();
  patch.work[1].highlights = ['Um', 'Dois'];
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'en' });
  assert.ok(merged.errors.some((error) => /mais destaques/.test(error)));
});

test('valida métricas inventadas', () => {
  const master = masterResume();
  const patch = tailoredPatch({
    basics: {
      label: 'Senior Backend Engineer',
      summary: 'Reduziu custos em 30% com Node.js.',
    },
  });
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'en' });
  const validation = validateMergedResume(merged.resume, master, { technologies: [] });
  assert.ok(validation.errors.some((error) => /Métrica sem lastro/.test(error)));
});

test('valida tecnologia inventada', () => {
  const master = masterResume();
  const patch = tailoredPatch({
    basics: {
      label: 'Senior Backend Engineer',
      summary: 'Backend engineer with Kafka experience.',
    },
  });
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'en' });
  const validation = validateMergedResume(merged.resume, master, { technologies: [] });
  assert.ok(validation.errors.some((error) => /Tecnologia sem lastro/.test(error)));
});

test('valida inflação de senioridade no label e nos cargos', () => {
  const master = masterResume();

  const staff = tailoredPatch();
  staff.basics.label = 'Staff Engineer';
  const mergedStaff = mergeTailoredPatch(master, staff, { targetLanguage: 'en' });
  const validationStaff = validateMergedResume(mergedStaff.resume, master, { technologies: [] });
  assert.ok(validationStaff.errors.some((error) => /senioridade maior/.test(error)));

  const inflated = tailoredPatch();
  inflated.work[1].position = 'Senior Backend Developer';
  const merged = mergeTailoredPatch(master, inflated, { targetLanguage: 'en' });
  const validation = validateMergedResume(merged.resume, master, { technologies: [] });
  assert.ok(validation.errors.some((error) => /senioridade maior/.test(error)));
});

test('avisa sobre destaque com pouca semelhança no mesmo idioma', () => {
  const master = masterResume();
  const patch = tailoredPatch({
    meta: { language: 'pt-BR' },
    basics: { label: 'Desenvolvedor Sênior', summary: 'Backend com Node.js.' },
    work: [
      {
        company: 'Acme',
        startDate: '2022-01',
        position: 'Desenvolvedor Sênior',
        highlights: ['Participou de reuniões semanais.'],
      },
      {
        company: 'Beta',
        startDate: '2019-01',
        position: 'Desenvolvedor',
        highlights: ['Java e Spring Boot'],
      },
    ],
    skills: [{ name: 'Backend', keywords: ['Node.js'] }],
  });
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'pt-BR' });
  const validation = validateMergedResume(merged.resume, master, { technologies: [] });
  assert.ok(validation.warnings.some((warning) => /pouca semelhança/.test(warning)));
});

test('tailorResume devolve o currículo adaptado e a cobertura', async () => {
  const master = masterResume();
  const result = await tailorResume({
    master,
    job: JOB,
    technologies: ['Node.js', 'Kubernetes', 'Kafka'],
    systemPrompt: 'Seja fiel ao mestre.',
    llm: { model: 'fake' },
    completion: async () => ({
      content: JSON.stringify(tailoredPatch()),
      finishReason: 'stop',
      usage: { total_tokens: 10 },
    }),
  });

  assert.equal(result.language, 'en');
  assert.equal(result.expectedLanguage, 'en');
  assert.equal(result.resume.work[0].position, 'Senior Backend Engineer');
  assert.deepEqual(result.coverage.covered, ['Node.js', 'Kubernetes']);
  assert.deepEqual(result.coverage.missing, ['Kafka']);
  assert.deepEqual(result.droppedSkills, ['Kafka']);
  assert.equal(result.attempts, 1);
});

test('tailorResume repara JSON inválido uma vez', async () => {
  const master = masterResume();
  let calls = 0;
  const result = await tailorResume({
    master,
    job: JOB,
    systemPrompt: 'x',
    llm: { model: 'fake' },
    completion: async () => {
      calls++;
      if (calls === 1) return { content: '{', finishReason: 'stop' };
      return { content: JSON.stringify(tailoredPatch()), finishReason: 'stop' };
    },
  });

  assert.equal(calls, 2);
  assert.equal(result.attempts, 2);
});

test('tailorResume repara erro de validação e depois desiste', async () => {
  const master = masterResume();
  const bad = tailoredPatch({
    basics: {
      label: 'Senior Backend Engineer',
      summary: 'Reduziu custos em 30%.',
    },
  });
  let calls = 0;

  await assert.rejects(
    () =>
      tailorResume({
        master,
        job: JOB,
        systemPrompt: 'x',
        llm: { model: 'fake' },
        completion: async () => {
          calls++;
          return { content: JSON.stringify(bad), finishReason: 'stop' };
        },
      }),
    (error) => {
      assert.ok(error instanceof TailorValidationError);
      assert.ok(error.errors.some((item) => /Métrica sem lastro/.test(item)));
      return true;
    }
  );
  assert.equal(calls, 2);
});

test('tailorResume dobra os tokens após truncamento', async () => {
  const master = masterResume();
  const tokens = [];
  const result = await tailorResume({
    master,
    job: JOB,
    systemPrompt: 'x',
    llm: { model: 'fake' },
    maxTokens: 1000,
    completion: async ({ maxTokens }) => {
      tokens.push(maxTokens);
      if (tokens.length === 1) return { content: '', finishReason: 'length' };
      return { content: JSON.stringify(tailoredPatch()), finishReason: 'stop' };
    },
  });

  assert.deepEqual(tokens, [1000, 2000]);
  assert.equal(result.attempts, 2);
});

test('tailorResume não embrulha erro de rate limit', async () => {
  const rateLimit = new Error('rate limit');
  rateLimit.status = 429;
  rateLimit.rateLimited = true;

  await assert.rejects(
    () =>
      tailorResume({
        master: masterResume(),
        job: JOB,
        systemPrompt: 'x',
        llm: { model: 'fake' },
        completion: async () => {
          throw rateLimit;
        },
      }),
    (error) => {
      assert.equal(error, rateLimit);
      return true;
    }
  );
});

test('tailorResume exige prompt do sistema', async () => {
  await assert.rejects(
    () =>
      tailorResume({
        master: masterResume(),
        job: JOB,
        systemPrompt: '',
        llm: { model: 'fake' },
        completion: async () => ({ content: '{}' }),
      }),
    /Prompt do sistema/
  );
});

test('artifactPaths sanitiza empresa/cargo e mantém o id', () => {
  const paths = artifactPaths('/tmp/saida', {
    company: 'Ação/Exemplo: Ltda',
    title: 'Dev Sênior (Remoto)',
    id: '4410262237',
  });
  assert.match(paths.baseName, /Acao Exemplo Ltda/);
  assert.match(paths.baseName, /Dev Senior \(Remoto\) \(4410262237\)/);
  assert.equal(paths.pdfPath, path.join('/tmp/saida', `${paths.baseName}.pdf`));
  assert.equal(paths.jsonPath, path.join('/tmp/saida', `${paths.baseName}.json`));
});

test('findExistingArtifact encontra pelo id e ignora diretório ausente', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'job-searcher-tailor-out-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await fs.writeFile(path.join(dir, 'Acme - Dev (4410262237).pdf'), 'pdf');
  await fs.writeFile(path.join(dir, 'Acme - Dev (9988776655).json'), '{}');

  assert.equal(
    await findExistingArtifact(dir, '4410262237'),
    path.join(dir, 'Acme - Dev (4410262237).pdf')
  );
  assert.equal(await findExistingArtifact(dir, '1111111111'), null);
  assert.equal(await findExistingArtifact(path.join(dir, 'nao-existe'), '4410262237'), null);
});

test('generateTailoredResume grava PDF+sidecar e respeita idempotência', async () => {
  const master = masterResume();
  const calls = { render: 0, save: null };
  const pdfBuffer = Buffer.from('%PDF-1.4 fake');
  const result = await generateTailoredResume({
    job: JOB,
    master,
    systemPrompt: 'x',
    llm: { model: 'fake-model' },
    outputDir: '/tmp/saida',
    completion: async () => ({
      content: JSON.stringify(tailoredPatch()),
      finishReason: 'stop',
      usage: { total_tokens: 10 },
    }),
    render: async () => {
      calls.render++;
      return pdfBuffer;
    },
    verify: async () => ({ ok: true, problems: [] }),
    save: async (payload) => {
      calls.save = payload;
    },
    findExisting: async () => null,
    now: () => new Date('2026-01-02T03:04:05Z'),
  });

  assert.equal(result.status, 'generated');
  assert.equal(calls.render, 1);
  assert.equal(calls.save.pdfBuffer, pdfBuffer);
  assert.equal(calls.save.sidecar.model, 'fake-model');
  assert.equal(calls.save.sidecar.generatedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(calls.save.sidecar.job.id, '4410262237');
  assert.deepEqual(calls.save.sidecar.coverage.missing, ['Kafka']);
  assert.ok(calls.save.pdfPath.endsWith('.pdf'));
  assert.ok(calls.save.jsonPath.endsWith('.json'));

  const skipped = await generateTailoredResume({
    job: JOB,
    master,
    systemPrompt: 'x',
    llm: { model: 'fake' },
    outputDir: '/tmp/saida',
    completion: async () => {
      throw new Error('não deveria chamar o LLM');
    },
    findExisting: async () => '/tmp/saida/existente.pdf',
  });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.existingPath, '/tmp/saida/existente.pdf');
});

test('generateTailoredResume falha quando a verificação ATS falha', async () => {
  await assert.rejects(
    () =>
      generateTailoredResume({
        job: JOB,
        master: masterResume(),
        systemPrompt: 'x',
        llm: { model: 'fake' },
        outputDir: '/tmp/saida',
        completion: async () => ({
          content: JSON.stringify(tailoredPatch()),
          finishReason: 'stop',
        }),
        render: async () => Buffer.from('%PDF-1.4 fake'),
        verify: async () => ({ ok: false, problems: ['seção ausente'] }),
        save: async () => {},
        findExisting: async () => null,
      }),
    /verificação ATS/
  );
});

test('generateTailoredResume exige id da vaga', async () => {
  await assert.rejects(
    () =>
      generateTailoredResume({
        job: { title: 'Dev', description: 'x' },
        master: masterResume(),
        systemPrompt: 'x',
        llm: { model: 'fake' },
        outputDir: '/tmp/saida',
      }),
    /sem id/
  );
});

test('casam experiências mesmo quando o patch usa outro formato de data', () => {
  const master = masterResume();
  const patch = tailoredPatch();
  patch.work[0].startDate = '01/2022';
  const merged = mergeTailoredPatch(master, patch, { targetLanguage: 'en' });

  assert.deepEqual(merged.errors, []);
  assert.equal(merged.resume.work[0].position, 'Senior Backend Engineer');
});
