'use strict';

const DEFAULT_BASE_URL = 'https://1xai.ir/v1';
const DEFAULT_MODEL = 'gemini-3.8-flash';

function extractText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      return typeof part?.text === 'string' ? part.text : '';
    }).join('').trim();
  }
  return '';
}

async function generateText({
  systemPrompt,
  maxOutputTokens = 1200,
  temperature = 0.7,
  model,
  timeoutMs = 60000
} = {}) {
  const apiKey = process.env.ONEXAI_API_KEY || process.env.AI_API_KEY;
  if (!apiKey) {
    const error = new Error('AI_PROVIDER_KEY_MISSING');
    error.code = 'AI_PROVIDER_KEY_MISSING';
    throw error;
  }
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) {
    throw new TypeError('systemPrompt is required');
  }

  const baseUrl = (process.env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const selectedModel = model || process.env.AI_MODEL || DEFAULT_MODEL;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: selectedModel,
        messages: [{ role: 'user', content: systemPrompt }],
        temperature,
        max_tokens: maxOutputTokens
      })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = data?.error?.message || data?.message || `AI provider HTTP ${response.status}`;
      const error = new Error(message);
      error.code = 'AI_PROVIDER_HTTP_ERROR';
      error.status = response.status;
      throw error;
    }

    const text = extractText(data?.choices?.[0]?.message?.content);
    if (!text) {
      const error = new Error('AI provider returned empty content');
      error.code = 'AI_PROVIDER_EMPTY_RESPONSE';
      throw error;
    }
    return { text, model: selectedModel, usage: data?.usage || null };
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('AI provider request timed out');
      timeoutError.code = 'AI_PROVIDER_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { generateText };
