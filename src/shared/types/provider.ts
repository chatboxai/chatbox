// Provider enums and types that are shared across the application
// This file helps prevent circular dependencies

export enum ModelProviderEnum {
  ChatboxAI = 'chatbox-ai',
  OpenAI = 'openai',
  OpenAIResponses = 'openai-responses',
  Azure = 'azure',
  // Persisted provider ID used by saved settings, sessions, and backups.
  GLM = 'chatglm-6b',
  Claude = 'claude',
  Gemini = 'gemini',
  Qwen = 'qwen',
  QwenPortal = 'qwen-portal',
  MiniMax = 'minimax',
  MiniMaxCN = 'minimax-cn',
  Moonshot = 'moonshot',
  MoonshotCN = 'moonshot-cn',
  Ollama = 'ollama',
  Groq = 'groq',
  DeepSeek = 'deepseek',
  SiliconFlow = 'siliconflow',
  VolcEngine = 'volcengine',
  MistralAI = 'mistral-ai',
  LMStudio = 'lm-studio',
  Perplexity = 'perplexity',
  XAI = 'xAI',
  OpenRouter = 'openrouter',
  TrustedRouter = 'trustedrouter',
  Bedrock = 'bedrock',
  VercelAIGateway = 'vercel-ai-gateway',
  OpenCodeGo = 'opencode-go',
  OpenCodeZen = 'opencode-zen',
  TencentHunyuan = 'tencent-hunyuan',
  XiaomiMiMo = 'xiaomi-mimo',
  LongCat = 'longcat',
  ZhipuGLMCodingPlan = 'zhipu-glm-coding-plan',
  FishAudio = 'fish-audio',
  Custom = 'custom',
}

export enum ModelProviderType {
  ChatboxAI = 'chatbox-ai',
  OpenAI = 'openai',
  Gemini = 'gemini',
  Claude = 'claude',
  OpenAIResponses = 'openai-responses',
}
