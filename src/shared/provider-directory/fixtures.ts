export const directoryListFixture = {
  window_end: '2026-12-02T00:00:00Z',
  sites: [
    {
      id: 1,
      name: 'Example Relay',
      logo_url: 'https://assets.chatboxai.app/provider-sites/1/relay.png',
      description: 'OpenAI and Claude compatible relay',
      website_url: 'https://relay.example.com',
      api_key_url: 'https://relay.example.com/keys',
      docs_url: 'https://relay.example.com/docs',
      primary_api_style: 'openai',
      endpoints: [
        {
          api_style: 'openai',
          api_host: 'https://api.relay.example.com',
          api_path: '/v1/chat/completions',
          models: [
            {
              model_id: 'gpt-6.2',
              nickname: '',
              capabilities: ['vision', 'tool_use', 'reasoning'],
              context_window: 400000,
              max_output: 128000,
            },
            {
              model_id: 'deepseek-v4',
              nickname: '',
              capabilities: ['tool_use'],
              context_window: null,
              max_output: null,
            },
          ],
        },
        {
          api_style: 'claude',
          api_host: 'https://claude.relay.example.com',
          api_path: '',
          models: [
            {
              model_id: 'claude-opus-5',
              nickname: '',
              capabilities: ['vision', 'tool_use', 'reasoning'],
              context_window: 1000000,
              max_output: null,
            },
            { model_id: 'gpt-6.2', nickname: '', capabilities: [], context_window: null, max_output: null },
          ],
        },
      ],
      metrics: { status: 'ok', users_7d: 1240, requests_7d: 356000 },
      updated_at: '2026-12-02T00:00:00Z',
    },
    {
      id: 2,
      name: 'Small Gateway',
      logo_url: 'https://assets.chatboxai.app/provider-sites/2/small.png',
      description: '',
      website_url: '',
      api_key_url: '',
      docs_url: '',
      primary_api_style: 'gemini',
      endpoints: [
        {
          api_style: 'gemini',
          api_host: 'https://g.small.example',
          api_path: '',
          models: [
            { model_id: 'gemini-3-pro', nickname: '', capabilities: [], context_window: null, max_output: null },
          ],
        },
      ],
      metrics: { status: 'insufficient', users_7d: null, requests_7d: null },
      updated_at: '2026-12-01T00:00:00Z',
    },
    {
      id: 3,
      name: 'Under Review API',
      logo_url: 'https://assets.chatboxai.app/provider-sites/3/review.png',
      description: '',
      website_url: '',
      api_key_url: '',
      docs_url: '',
      primary_api_style: 'openai-responses',
      endpoints: [
        {
          api_style: 'openai-responses',
          api_host: 'https://r.example',
          api_path: '',
          models: [{ model_id: 'gpt-6.2', nickname: '', capabilities: [], context_window: null, max_output: null }],
        },
      ],
      metrics: { status: 'under_review', users_7d: null, requests_7d: null },
      updated_at: '2026-12-01T00:00:00Z',
    },
    {
      id: 4,
      name: 'Fresh Relay',
      logo_url: '',
      description: 'Claude compatible relay',
      website_url: 'https://fresh.example',
      api_key_url: '',
      docs_url: '',
      primary_api_style: 'claude',
      endpoints: [
        {
          api_style: 'claude',
          api_host: 'https://fresh.example',
          api_path: '',
          models: [
            { model_id: 'claude-sonnet-5', nickname: '', capabilities: [], context_window: null, max_output: null },
          ],
        },
      ],
      metrics: { status: 'collecting', users_7d: null, requests_7d: null },
      updated_at: '2026-12-03T00:00:00Z',
    },
  ],
}

export const directorySiteFixture = {
  ...directoryListFixture.sites[0],
  models: [
    {
      model_id: 'gpt-6.2',
      requests: 210000,
      success_rate: 0.987,
      success_rate_ci: [0.985, 0.989],
      ttft_p50_ms: 820,
      ttft_p90_ms: 2400,
      tps_p50: 62.4,
      samples: 1800,
      logged_in_share: 0.41,
    },
    {
      model_id: 'deepseek-v4',
      requests: 60,
      success_rate: null,
      success_rate_ci: null,
      ttft_p50_ms: null,
      ttft_p90_ms: null,
      tps_p50: null,
      samples: 8,
      logged_in_share: null,
    },
    {
      model_id: 'claude-opus-5',
      requests: 40000,
      success_rate: 0.962,
      success_rate_ci: [0.958, 0.966],
      ttft_p50_ms: 1450,
      ttft_p90_ms: null,
      tps_p50: 48.9,
      samples: 120,
      logged_in_share: 0.38,
    },
  ],
}

export const directoryCollectingSiteFixture = {
  ...directoryListFixture.sites[3],
  models: [
    {
      model_id: 'claude-sonnet-5',
      requests: null,
      success_rate: null,
      success_rate_ci: null,
      ttft_p50_ms: null,
      ttft_p90_ms: null,
      tps_p50: null,
      samples: null,
      logged_in_share: null,
    },
  ],
}
