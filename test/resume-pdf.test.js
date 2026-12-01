'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeMasterResume } = require('../src/master-resume');
const { extractTextFromPdfBuffer } = require('../src/resume');
const {
  buildContactSegments,
  formatDateRange,
  labelsFor,
  renderResumePdfBuffer,
  sanitizePdfText,
  verifyPdfText,
} = require('../src/resume-pdf');

function master(overrides = {}) {
  return normalizeMasterResume({
    meta: { language: 'pt-BR' },
    basics: {
      name: 'João Gonçalves',
      label: 'Desenvolvedor Backend Sênior',
      email: 'joao@example.com',
      phone: '+55 11 99999-9999',
      summary: 'Desenvolvedor com experiência em APIs REST, microsserviços e cloud.',
      location: { city: 'São Paulo', region: 'SP', countryCode: 'BR' },
      profiles: [{ network: 'LinkedIn', url: 'https://www.linkedin.com/in/joao' }],
    },
    work: [
      {
        name: 'Empresa Exemplo',
        position: 'Desenvolvedor Sênior',
        startDate: '2022-03',
        endDate: '',
        location: 'São Paulo, SP',
        highlights: [
          'Desenvolveu APIs em Node.js e TypeScript.',
          'Operou serviços com PostgreSQL e Kubernetes.',
        ],
      },
    ],
    education: [
      {
        institution: 'Universidade Exemplo',
        area: 'Ciência da Computação',
        studyType: 'Bacharelado',
        startDate: '2015-02',
        endDate: '2019-12',
      },
    ],
    skills: [{ name: 'Backend', keywords: ['Node.js', 'Java', 'Spring Boot'] }],
    projects: [
      {
        name: 'Projeto Exemplo',
        description: 'Projeto pessoal em Node.js.',
        highlights: ['Publicou uma demonstração.'],
      },
    ],
    certificates: [{ name: 'Certificação Exemplo', issuer: 'Emissor', date: '2024-05' }],
    languages: [{ language: 'Português', fluency: 'Nativo' }],
    ...overrides,
  }).resume;
}

test('renderiza um PDF ATS legível com acentos e seções na ordem', async () => {
  const resume = master();
  const buffer = await renderResumePdfBuffer(resume, {
    language: 'pt-BR',
    technologies: ['Node.js', 'Kubernetes'],
  });

  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  const text = await extractTextFromPdfBuffer(buffer);
  const normalized = text.replace(/\s+/g, ' ');

  assert.match(normalized, /João Gonçalves/);
  assert.match(normalized, /São Paulo/);
  assert.match(normalized, /Experiência Profissional/);
  assert.match(normalized, /Formação Acadêmica/);
  assert.match(normalized, /Ciência da Computação/);
  assert.match(normalized, /• Desenvolveu APIs em Node\.js/);
  assert.ok(normalized.indexOf('Resumo Profissional') < normalized.indexOf('Experiência Profissional'));
  assert.ok(
    normalized.indexOf('Experiência Profissional') < normalized.indexOf('Formação Acadêmica')
  );

  const check = await verifyPdfText(buffer, { resume, language: 'pt-BR' });
  assert.equal(check.ok, true, check.problems.join('; '));
});

test('renderiza os rótulos em inglês', async () => {
  const resume = master({ meta: { language: 'en' } });
  const buffer = await renderResumePdfBuffer(resume, { language: 'en' });
  const text = (await extractTextFromPdfBuffer(buffer)).replace(/\s+/g, ' ');

  assert.match(text, /Professional Summary/);
  assert.match(text, /Work Experience/);
  assert.match(text, /Education/);
  assert.doesNotMatch(text, /Experiência Profissional/);

  const check = await verifyPdfText(buffer, { resume, language: 'en' });
  assert.equal(check.ok, true, check.problems.join('; '));
});

test('currículo longo pagina e preserva a última seção', async () => {
  const work = Array.from({ length: 12 }, (_, index) => ({
    name: `Empresa ${index + 1}`,
    position: 'Desenvolvedor',
    startDate: `${2010 + index}-01`,
    endDate: `${2011 + index}-12`,
    location: 'Remoto',
    highlights: [
      `Entrega importante número ${index + 1}.`,
      `Outra entrega relevante da empresa ${index + 1}.`,
      `Terceira entrega da empresa ${index + 1}.`,
    ],
  }));
  const resume = master({ work });

  const buffer = await renderResumePdfBuffer(resume, { language: 'pt-BR' });
  const text = (await extractTextFromPdfBuffer(buffer)).replace(/\s+/g, ' ');

  assert.match(text, /Entrega importante número 12/);
  assert.match(text, /Idiomas/);
  assert.match(text, /Português - Nativo/);

  const check = await verifyPdfText(buffer, { resume, language: 'pt-BR' });
  assert.equal(check.ok, true, check.problems.join('; '));
});

test('verificação acusa seção ausente', async () => {
  const resume = master();
  const buffer = await renderResumePdfBuffer(resume, { language: 'en' });
  const check = await verifyPdfText(buffer, { resume, language: 'pt-BR' });
  assert.equal(check.ok, false);
  assert.ok(check.problems.length > 0);
});

test('sanitiza caracteres fora do WinAnsi e mantém acentos', () => {
  assert.equal(sanitizePdfText('Ação — “teste”… 😀 中文'), 'Ação - "teste"... ? ??');
  assert.equal(sanitizePdfText('  espaços\n\n demais  '), 'espaços demais');
});

test('monta contato e datas para o template', () => {
  const resume = master();
  const segments = buildContactSegments(resume.basics);
  assert.deepEqual(
    segments.map((segment) => segment.text),
    [
      'joao@example.com',
      '+55 11 99999-9999',
      'São Paulo, SP',
      'LinkedIn: https://www.linkedin.com/in/joao',
    ]
  );
  assert.equal(segments[0].link, 'mailto:joao@example.com');

  const labels = labelsFor('pt-BR');
  assert.equal(formatDateRange('2022-03', '', labels), '03/2022 - Atual');
  assert.equal(formatDateRange('2019-08', '2022-02', labels), '08/2019 - 02/2022');
  assert.equal(labelsFor('en').present, 'Present');
  assert.equal(labelsFor('es').summary, 'Professional Summary');
});
