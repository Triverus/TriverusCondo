import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENROUTER_BASE_URL,
  OPENROUTER_MANDATORY_PROVIDER_PREFERENCES,
  buildEnforcedProviderPreferences,
  getOpenRouterPrivacyPolicy,
  normalizeOpenRouterModel,
  createOpenRouterChatCompletion,
  fetchOpenRouterCatalog,
} from '../openrouterService.js';

describe('Triverus OpenRouter Initial Integration & Privacy Policy Tests', () => {
  test('1. Base URL e políticas de privacidade obrigatórias estão travadas', () => {
    assert.equal(OPENROUTER_BASE_URL, 'https://openrouter.ai/api/v1');
    assert.equal(OPENROUTER_MANDATORY_PROVIDER_PREFERENCES.zdr, true);
    assert.equal(OPENROUTER_MANDATORY_PROVIDER_PREFERENCES.data_collection, 'deny');
    assert.equal(OPENROUTER_MANDATORY_PROVIDER_PREFERENCES.allow_fallbacks, false);

    const policy = getOpenRouterPrivacyPolicy();
    assert.deepEqual(policy, {
      zdr: true,
      data_collection: 'deny',
      allow_fallbacks: false,
      external_plugins_allowed: false,
    });
  });

  test('2. buildEnforcedProviderPreferences impede redução automática de ZDR, data_collection ou allow_fallbacks', () => {
    const attemptDowngrade = buildEnforcedProviderPreferences({
      zdr: false,
      data_collection: 'allow',
      allow_fallbacks: true,
      sort: 'price',
    });

    assert.equal(attemptDowngrade.zdr, true);
    assert.equal(attemptDowngrade.data_collection, 'deny');
    assert.equal(attemptDowngrade.allow_fallbacks, false);
    assert.equal(attemptDowngrade.sort, 'price');
  });

  test('3. Bloqueio estrito de plugins externos e OCR terceirizado na OpenRouter', async () => {
    const prevKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-placeholder-never-used';
    try {
      const res = await createOpenRouterChatCompletion({
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Teste' }],
        plugins: [{ id: 'file-parser', pdf: { engine: 'mistral-ocr' } }],
      });

      assert.equal(res.ok, false);
      assert.equal(res.httpStatus, 403);
      assert.equal(res.error?.code, 'OPENROUTER_EXTERNAL_PLUGINS_FORBIDDEN');
      assert.equal(res.error?.type, 'privacy_policy_violation');
    } finally {
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
    }
  });

  test('4. Normalização preserva ID canônico com prefixo e diferencia elegibilidade/ZDR', () => {
    const rawGoogle = {
      id: 'google/gemini-2.5-flash',
      canonical_slug: 'google/gemini-2.5-flash',
      name: 'Google: Gemini 2.5 Flash',
      description: 'Fast multimodal model',
      created: 1740000000,
      context_length: 1000000,
      pricing: {
        prompt: '0.00000015',
        completion: '0.0000006',
        request: '0',
        image: '0',
      },
      architecture: {
        modality: 'text+image->text',
        input_modalities: ['text', 'image', 'file'],
        output_modalities: ['text'],
        tokenizer: 'Gemini',
      },
      top_provider: {
        context_length: 1000000,
        max_completion_tokens: 65535,
        is_moderated: false,
      },
      supported_parameters: ['tools', 'tool_choice', 'structured_outputs', 'temperature'],
    };

    const rawRestricted = {
      id: 'anthropic/claude-3.5-sonnet',
      name: 'Anthropic: Claude 3.5 Sonnet',
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015' },
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      supported_parameters: ['tools'],
    };

    const eligibleUserIds = new Set(['google/gemini-2.5-flash']);
    const zdrProvidersByModelId = new Map([['google/gemini-2.5-flash', new Set(['Google Vertex'])]]);

    const normGoogle = normalizeOpenRouterModel(rawGoogle, {
      eligibleUserIds,
      zdrProvidersByModelId,
      hasZdrIndex: true,
    });

    const normRestricted = normalizeOpenRouterModel(rawRestricted, {
      eligibleUserIds,
      zdrProvidersByModelId,
      hasZdrIndex: true,
    });

    assert.ok(normGoogle);
    assert.equal(normGoogle.id, 'google/gemini-2.5-flash');
    assert.equal(normGoogle.developer, 'google');
    assert.equal(normGoogle.supportsTools, true);
    assert.equal(normGoogle.contextLength, 1000000);
    assert.equal(normGoogle.pricing.inputPerMillionUsd, 0.15);
    assert.equal(normGoogle.pricing.outputPerMillionUsd, 0.6);
    assert.deepEqual(normGoogle.inputModalities, ['text', 'image', 'file']);
    assert.equal(normGoogle.eligibleForAccount, true);
    assert.equal(normGoogle.zdrCompatible, true);
    assert.equal(normGoogle.privacyCompatible, true);

    assert.ok(normRestricted);
    assert.equal(normRestricted.id, 'anthropic/claude-3.5-sonnet');
    assert.equal(normRestricted.developer, 'anthropic');
    assert.equal(normRestricted.eligibleForAccount, false);
    assert.equal(normRestricted.zdrCompatible, false);
    assert.equal(normRestricted.privacyCompatible, false);
  });

  test('5. Sem OPENROUTER_API_KEY não inventa modelos estáticos', async () => {
    const prevKey = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      const cat = await fetchOpenRouterCatalog();
      assert.equal(cat.ok, false);
      assert.equal(cat.keyConfigured, false);
      assert.equal(cat.models.length, 0);
      assert.equal(cat.eligibleModels.length, 0);
    } finally {
      if (prevKey !== undefined) process.env.OPENROUTER_API_KEY = prevKey;
    }
  });
});
