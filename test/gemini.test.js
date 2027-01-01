'use strict';

// Gemini (Google AI Studio) ayarları ve kota/yük hatalarında davranış; ağ yok.

const test = require('node:test');
const assert = require('node:assert/strict');

const ANAHTARLAR = ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GLM_API_KEY', 'ZHIPU_API_KEY'];
for (const k of ANAHTARLAR) delete process.env[k];

const { resolveLlmConfig, chatCompletion, generateValidatedParser, isLocalEndpoint } = require('../src/ingest/llmAyristiriciUret');

function yanit(status, govde, basliklar = {}) {
  return {
    ok: status < 400, status, headers: new Headers(basliklar),
    text: async () => (typeof govde === 'string' ? govde : JSON.stringify(govde)),
    json: async () => govde,
  };
}
const tamam = (metin) => yanit(200, { choices: [{ message: { content: metin } }] });

async function sahteAgla(yanitlar, is) {
  const eski = global.fetch;
  const istekler = [];
  global.fetch = async (url, init) => {
    istekler.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return yanitlar[Math.min(istekler.length, yanitlar.length) - 1];
  };
  try { return { sonuc: await is(), istekler }; } finally { global.fetch = eski; }
}

test('GEMINI_API_KEY tanımlıysa eski DeepSeek anahtarından önce gelir', () => {
  process.env.GEMINI_API_KEY = 'test-g';
  process.env.DEEPSEEK_API_KEY = 'test-d';
  try {
    const c = resolveLlmConfig();
    assert.equal(c.provider, 'gemini');
    assert.equal(c.apiKey, 'test-g');
    assert.ok(c.fallbackModel && c.fallbackModel !== c.model);
    assert.equal(isLocalEndpoint(c), false, 'maskesiz metin Gemini\'ye gönderilemez');
  } finally { delete process.env.GEMINI_API_KEY; delete process.env.DEEPSEEK_API_KEY; }
});

test('Gemini isteği: doğru uç nokta, anahtar yalnız başlıkta, temperature yok', async () => {
  const { sonuc, istekler } = await sahteAgla([tamam('TAMAM')],
    () => chatCompletion([{ role: 'user', content: 'x' }], resolveLlmConfig({ provider: 'gemini', apiKey: 'gizli-anahtar' })));
  assert.equal(sonuc.content, 'TAMAM');
  const [i] = istekler;
  assert.equal(i.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(i.headers.Authorization, 'Bearer gizli-anahtar');
  assert.ok(!('temperature' in i.body));
});

test('diğer sağlayıcılarda temperature gönderilmeye devam eder', async () => {
  const { istekler } = await sahteAgla([tamam('x')],
    () => chatCompletion([], resolveLlmConfig({ provider: 'deepseek', apiKey: 'a' })));
  assert.equal(istekler[0].body.temperature, 0.1);
});

test('dakikalık kota: sunucunun istediği süre beklenip yeniden denenir', async () => {
  const beklemeler = [];
  const config = { ...resolveLlmConfig({ provider: 'gemini', apiKey: 'a' }), bekle: async (ms) => { beklemeler.push(ms); } };
  const kota = yanit(429, { error: { message: 'quota', details: [{ quotaId: 'PerMinute' }, { retryDelay: '7s' }] } });
  const { sonuc, istekler } = await sahteAgla([kota, yanit(503, 'yogun'), tamam('oldu')], () => chatCompletion([], config));
  assert.equal(sonuc.ok, true);
  assert.equal(istekler.length, 3);
  assert.equal(beklemeler[0], 7250);
});

test('günlük kota beklenmez; hata geçici işaretlenir', async () => {
  const config = { ...resolveLlmConfig({ provider: 'gemini', apiKey: 'a' }), bekle: async () => assert.fail('beklememeli') };
  const { sonuc, istekler } = await sahteAgla([yanit(429, { error: { message: 'GenerateRequestsPerDayPerProject' } })], () => chatCompletion([], config));
  assert.equal(istekler.length, 1);
  assert.equal(sonuc.ok, false);
  assert.equal(sonuc.gecici, true);
  assert.match(sonuc.error, /kota/);
});

test('geçersiz anahtar yeniden denenmez ve geçici sayılmaz', async () => {
  const { sonuc, istekler } = await sahteAgla([yanit(400, [{ error: { message: 'Please pass a valid API key' } }])],
    () => chatCompletion([], resolveLlmConfig({ provider: 'gemini', apiKey: 'a' })));
  assert.equal(istekler.length, 1);
  assert.equal(sonuc.gecici, false);
  assert.match(sonuc.error, /anahtar/);
});

test('ana modelin kotası dolunca yedek modele geçilir ve orada kalınır', async () => {
  const gunluk = yanit(429, 'PerDay');
  const { sonuc, istekler } = await sahteAgla([gunluk, tamam('```js\nmodule.exports={extract(){return null}}\n```')],
    () => generateValidatedParser({ text: 'Fatura No: ABC2026000000001\nÖdenecek Tutar 10,00 TL\n', options: { provider: 'gemini', apiKey: 'a', maxAttempts: 2 }, log: () => {} }));
  const modeller = istekler.map((i) => i.body.model);
  assert.deepEqual(modeller, ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.8-flash']);
  assert.equal(sonuc.success, false);
});
