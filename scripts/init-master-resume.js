#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');

const { loadConfig } = require('../src/config');
const { isLlmConfigured } = require('../src/llm');
const { bootstrapMasterResume, saveMasterResume } = require('../src/master-resume');
const { loadResumeText } = require('../src/resume');

const HELP = `Uso: node scripts/init-master-resume.js --resume=PATH [opções]

Converte um currículo em PDF (arquivo ou diretório com PDFs) em um currículo
mestre estruturado (JSON Resume simplificado), usado para gerar currículos por
vaga. O texto é enviado ao LLM configurado. Revise o JSON gerado antes de usar.

Opções:
  --resume=PATH     PDF ou diretório com PDFs (padrão: RESUME_PATH do .env)
  --out=PATH        Arquivo JSON de saída (padrão: MASTER_RESUME_FILE do .env)
  --max-chars=N     Limite de caracteres extraídos (padrão: 20000)
  --max-tokens=N    Limite de tokens da resposta do LLM (padrão: TAILOR_MAX_TOKENS)
  --force           Sobrescreve o arquivo de saída se já existir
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
    resume: null,
    out: null,
    force: false,
    maxChars: null,
    maxTokens: null,
    help: false,
  };

  for (const argument of argv) {
    if (argument === '--force') options.force = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument.startsWith('--resume=')) {
      options.resume = argument.slice('--resume='.length).trim();
      if (!options.resume) throw new Error('--resume precisa de um caminho.');
    } else if (argument.startsWith('--out=')) {
      options.out = argument.slice('--out='.length).trim();
      if (!options.out) throw new Error('--out precisa de um caminho.');
    } else if (argument.startsWith('--max-chars=')) {
      options.maxChars = parsePositiveInt(argument.slice('--max-chars='.length), '--max-chars');
    } else if (argument.startsWith('--max-tokens=')) {
      options.maxTokens = parsePositiveInt(argument.slice('--max-tokens='.length), '--max-tokens');
    } else {
      throw new Error(`Argumento desconhecido: ${argument}. Use --help.`);
    }
  }

  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const config = loadConfig({ master: options.out, maxTokens: options.maxTokens });
  if (config.proxy) {
    console.log(`Proxy: ${config.proxy.description}`);
  }
  const resumePath = options.resume || config.resumePath;

  if (!resumePath) {
    throw new Error(
      'Informe o PDF de origem com --resume=PATH ou defina RESUME_PATH no .env. ' +
        'Use --help para ver as opções.'
    );
  }

  if (!isLlmConfigured(config.llm)) {
    throw new Error(
      'O bootstrap do currículo mestre requer LLM_API_KEY, LLM_BASE_URL e LLM_MODEL no .env.'
    );
  }

  const output = config.masterResumeFile;
  try {
    await fs.access(output);
    if (!options.force) {
      throw new Error(
        `Já existe um currículo mestre em ${output}. Revise-o ou use --force para sobrescrever.`
      );
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  console.log(`Lendo currículo em ${resumePath}...`);
  const loaded = await loadResumeText(resumePath, {
    maxChars: options.maxChars || 20000,
    onWarning: (message) => console.warn(`  ${message}`),
  });

  if (!loaded.text) {
    throw new Error(
      `Nenhum texto extraível encontrado em ${resumePath}. ` +
        'Use um PDF de texto ou preencha o currículo mestre manualmente ' +
        '(veja curriculo.example.json).'
    );
  }

  console.log(
    `Currículo: ${loaded.files.length} PDF(s), ${loaded.text.length} caracteres` +
      `${loaded.truncated ? ' (truncado)' : ''}.`
  );
  console.log('Convertendo o texto em JSON estruturado...');

  const result = await bootstrapMasterResume({
    text: loaded.text,
    llm: config.llm,
    maxTokens: config.tailorMaxTokens,
  });

  await saveMasterResume(output, result.resume);

  for (const warning of result.warnings) console.warn(`AVISO: ${warning}`);

  console.log('');
  console.log(`Currículo mestre salvo em ${output}.`);
  console.log(
    `Experiências: ${result.resume.work.length} | Formações: ${result.resume.education.length} | ` +
      `Grupos de habilidades: ${result.resume.skills.length}.`
  );
  console.log('Revise o JSON e ajuste o que o LLM tiver interpretado errado.');
  console.log('');
  console.log('Próximo passo:');
  console.log('  npm run tailor -- --job=<link da vaga>');
  console.log('  npm start -- --tailor');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Erro: ${error.message}`);
    if (process.env.DEBUG) console.error(error.stack);
    process.exitCode = 1;
  });
}

module.exports = { HELP, parseArgs, main };
