import { describe, it, expect, vi } from 'vitest';
import { createOpenRouterAdapter } from '../llm/openRouterAdapter.js';

describe('TMC OpenRouter LLM Adapter', () => {
  it('API key yoksa diagnostic üretir ve fetch çağırmaz', async () => {
    const fetchMock = vi.fn();
    const adapter = createOpenRouterAdapter({
      apiKey: undefined,
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const oldKey = process.env['OPENROUTER_API_KEY'];
    delete process.env['OPENROUTER_API_KEY'];

    try {
      const res = await adapter.complete({
        taskType: 'generate',
        prompt: 'hello',
      });

      expect(res.diagnostics.some(d => d.code === 'MISSING_OPENROUTER_API_KEY')).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      process.env['OPENROUTER_API_KEY'] = oldKey;
    }
  });

  it('Model yoksa diagnostic üretir ve fetch çağırmaz', async () => {
    const fetchMock = vi.fn();
    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: undefined,
      fetchImpl: fetchMock as any,
    });

    const oldModel = process.env['OPENROUTER_MODEL'];
    delete process.env['OPENROUTER_MODEL'];

    try {
      const res = await adapter.complete({
        taskType: 'generate',
        prompt: 'hello',
      });

      expect(res.diagnostics.some(d => d.code === 'MISSING_OPENROUTER_MODEL')).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      process.env['OPENROUTER_MODEL'] = oldModel;
    }
  });

  it('Empty prompt diagnostic üretir', async () => {
    const fetchMock = vi.fn();
    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: '   ',
    });

    expect(res.diagnostics.some(d => d.code === 'EMPTY_PROMPT')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Başarılı mock fetch response content döndürür', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: 'generated text content',
            },
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 20,
        },
      }),
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: 'hello',
    });

    expect(res.content).toBe('generated text content');
    expect(res.diagnostics).toHaveLength(0);
    expect(res.usage?.inputTokens).toBe(10);
    expect(res.usage?.outputTokens).toBe(20);
  });

  it('HTTP error diagnostic üretir', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => 'Invalid API Key',
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: 'hello',
    });

    expect(res.content).toBe('');
    expect(res.diagnostics.some(d => d.code === 'OPENROUTER_HTTP_ERROR')).toBe(true);
  });

  it('Invalid JSON diagnostic üretir', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        throw new Error('Not valid json');
      },
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: 'hello',
    });

    expect(res.content).toBe('');
    expect(res.diagnostics.some(d => d.code === 'OPENROUTER_JSON_PARSE_ERROR')).toBe(true);
  });

  it('Usage response’dan okunur', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'test' } }],
        usage: {
          prompt_tokens: 15,
          completion_tokens: 25,
        },
      }),
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: 'hello',
    });

    expect(res.usage?.inputTokens).toBe(15);
    expect(res.usage?.outputTokens).toBe(25);
  });

  it('Usage yoksa yaklaşık token usage hesaplanır', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'test output text content' } }],
        usage: null,
      }),
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      fetchImpl: fetchMock as any,
    });

    const res = await adapter.complete({
      taskType: 'generate',
      prompt: 'test input',
    });

    expect(res.usage?.inputTokens).toBeGreaterThan(0);
    expect(res.usage?.outputTokens).toBeGreaterThan(0);
  });

  it('Request body doğru model ve messages içerir', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok' } }],
      }),
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/my-custom-model',
      fetchImpl: fetchMock as any,
    });

    await adapter.complete({
      taskType: 'generate',
      prompt: 'my prompt text',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const bodyObj = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(bodyObj.model).toBe('openai/my-custom-model');
    expect(bodyObj.messages[0].content).toBe('my prompt text');
  });

  it('Headers Authorization, Content-Type, HTTP-Referer, X-Title içerir', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok' } }],
      }),
    });

    const adapter = createOpenRouterAdapter({
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o',
      httpReferer: 'http://test-referer',
      xTitle: 'Test App Title',
      fetchImpl: fetchMock as any,
    });

    await adapter.complete({
      taskType: 'generate',
      prompt: 'hello',
    });

    const headers = fetchMock.mock.calls[0]![1].headers;
    expect(headers['Authorization']).toBe('Bearer sk-or-123');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['HTTP-Referer']).toBe('http://test-referer');
    expect(headers['X-Title']).toBe('Test App Title');
  });
});
