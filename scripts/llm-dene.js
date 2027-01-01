'use strict';

// Yapay zeka anahtarını ve modellerini dener. Fatura verisi göndermez.
// Kullanım: npm run llm:dene

const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* ayar dosyası yok */ }
const { resolveLlmConfig, hasUsableConfig, chatCompletion } = require('../src/ingest/llmAyristiriciUret');

async function main() {
  const config = resolveLlmConfig();
  console.log(`Sağlayıcı: ${config.providerName}`);
  if (!hasUsableConfig(config)) {
    console.error('API anahtarı tanımlı değil. Örnek (PowerShell):  $env:GEMINI_API_KEY="<anahtarınız>"');
    return 1;
  }
  let calisan = 0;
  for (const model of [...new Set([config.model, config.fallbackModel].filter(Boolean))]) {
    const bas = Date.now();
    const res = await chatCompletion(
      [{ role: 'user', content: 'Yalnızca şu kelimeyi yaz: TAMAM' }],
      { ...config, model, maxRetries: 0, timeoutMs: 30000 },
    );
    if (res.ok) calisan++;
    console.log(res.ok ? `  [OK]   ${model} (${((Date.now() - bas) / 1000).toFixed(1)} sn)` : `  [HATA] ${model}: ${res.error}`);
  }
  return calisan ? 0 : 1;
}

main().then((kod) => { process.exitCode = kod; });
