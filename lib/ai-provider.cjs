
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

function getProviderConfig(model) {
  const apiKey = process.env.ONEXAI_API_KEY || process.env.AI_API_KEY;

  if (!apiKey) {
    const error = new Error('AI_PROVIDER_KEY_MISSING');
    error.code = 'AI_PROVIDER_KEY_MISSING';
    throw error;
  }

  const baseUrl = (
    process.env.AI_BASE_URL || DEFAULT_BASE_URL
  ).replace(/\/+$/, '');

  return {
    apiKey,
    baseUrl,
    model: model || process.env.AI_MODEL || DEFAULT_MODEL
  };
}

async function requestCompletion({
  messages,
  maxOutputTokens = 1200,
  temperature = 0.7,
  model,
  timeoutMs = 60000
} = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError('messages are required');
  }

  const config = getProviderConfig(model);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `${config.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature,
          max_tokens: maxOutputTokens
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        data?.error?.message ||
        data?.message ||
        `AI provider HTTP ${response.status}`;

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

    return {
      text,
      model: config.model,
      usage: data?.usage || null
    };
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

async function generateText({
  systemPrompt,
  maxOutputTokens = 1200,
  temperature = 0.7,
  model,
  timeoutMs = 60000
} = {}) {
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) {
    throw new TypeError('systemPrompt is required');
  }

  return requestCompletion({
    messages: [
      { role: 'user', content: systemPrompt }
    ],
    maxOutputTokens,
    temperature,
    model,
    timeoutMs
  });
}

async function generateChatCompletion({
  systemPrompt,
  messages = [],
  maxOutputTokens = 1200,
  temperature = 0.7,
  model,
  timeoutMs = 60000
} = {}) {
  if (!Array.isArray(messages)) {
    throw new TypeError('messages must be an array');
  }

  const chatMessages = [];

  if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
    chatMessages.push({
      role: 'system',
      content: systemPrompt.trim()
    });
  }

  for (const message of messages) {
    if (
      !message ||
      !['user', 'assistant'].includes(message.role) ||
      typeof message.content !== 'string' ||
      !message.content.trim()
    ) {
      continue;
    }

    chatMessages.push({
      role: message.role,
      content: message.content.trim()
    });
  }

  return requestCompletion({
    messages: chatMessages,
    maxOutputTokens,
    temperature,
    model,
    timeoutMs
  });
}

module.exports = {
  generateText,
  generateChatCompletion
};
